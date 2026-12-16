import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelRequest } from "@yomni/contracts";
import type { ConnectionAdapter, RuntimePorts, ThreadBinding } from "../src/adapter";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { AcpRuntime } from "../src/protocols/acp-runtime";
import { ClaudeRuntime } from "../src/protocols/claude-runtime";
import { CodexRuntime } from "../src/protocols/codex-runtime";
import { AcpStdioRpc } from "../src/transport/acp-stdio-rpc";
import { StdioRpc } from "../src/transport/stdio-rpc";
import { spawnCli } from "../src/transport/launch";

let root: string, exe: string, trace: string;
const sessionId = "chat" as ModelRequest["sessionId"];
const selection = {
  profileId: "profile",
  model: "test",
  reasoningEffort: "none" as const,
};
const previous = { threadId: "original", lastMessageId: "old" };
const protocols = ["claude", "acp", "codex"] as const;
type Protocol = (typeof protocols)[number];
type Fault =
  | "disconnect"
  | "after-write"
  | "abort"
  | "handover"
  | "newer"
  | "normal"
  | "account-change";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "unsent-native-"));
  exe = join(root, "agent.cjs");
  trace = join(root, "sent.jsonl");
  await writeFile(trace, "");
  await writeFile(
    exe,
    `
    const fs=require("node:fs");
    const send=row=>console.log(JSON.stringify({jsonrpc:"2.0",...row}));
    const lines=require("node:readline").createInterface({input:process.stdin});
    lines.on("line",line=>{
      const row=JSON.parse(line);
      const {type,method,id}=row;
      if(type==="control_request")return send({type:"control_response",response:{request_id:row.request_id,subtype:"success",response:{}}});
      if(method==="initialize")return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}}}});
      if(method==="thread/start"||method==="thread/resume")return send({id,result:{thread:{id:row.params.threadId??"native"}}});
      if(method==="session/new"||method==="session/load")return send({id,result:{sessionId:row.params.sessionId??"native",models:{currentModelId:"test",availableModels:[{modelId:"test",name:"Test"}]}}});
      if(type==="user"||method==="turn/start"||method==="session/prompt"){
        fs.appendFileSync(${JSON.stringify(trace)},line+"\\n");
        if(process.argv[2]==="handover")return process.exit(0);
        if(type==="user")return send({type:"result",session_id:row.session_id,subtype:"success",user_message_uuid:row.uuid});
        if(method==="session/prompt")return send({id,result:{sessionId:row.params.sessionId,stopReason:"end_turn"}});
        send({id,result:{turn:{id:"delivered"}}});
        return send({method:"turn/completed",params:{threadId:row.params.threadId,turn:{id:"delivered",status:"completed"}}});
      }
      if(id!==undefined)send({id,result:{}});
    });
  `,
  );
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});
const load = (protocol: Protocol) =>
  new ConnectionStore(root).loadConversationBinding(
    protocol,
    sessionId,
    "test",
  );
const sent = async () =>
  (await readFile(trace, "utf8")).split("\n").filter(Boolean);

async function run(
  protocol: Protocol, fault: Fault, edit = false,
  replay?: (request: ModelRequest) => ModelRequest,
  observeChild?: (child: ReturnType<typeof spawnCli>) => void,
) {
  const store = new ConnectionStore(root);
  const controller = new AbortController();
  const variable =
    protocol === "acp"
      ? "KIMI_CODE_HOME"
      : protocol === "claude"
        ? "CLAUDE_CONFIG_DIR"
        : "CODEX_HOME";
  vi.stubEnv(variable, join(root, "first"));
  let disconnect: () => Promise<void>;
  const save = (binding: ThreadBinding) =>
    store.saveConversationBinding(protocol, sessionId, "test", binding);
  const ports: RuntimePorts = {
    load: () => load(protocol),
    save: async (_, binding) => {
      await save(binding);
      if (!binding.pending) return;
      if (fault === "abort") controller.abort();
      if (fault === "account-change")
        vi.stubEnv(variable, join(root, "changed"));
      if (fault === "after-write") throw new Error("receipt lost after commit");
      if (fault === "newer") {
        await save({ threadId: "other", lastMessageId: "other-input" });
        throw new Error("receipt lost after commit");
      }
      if (fault === "disconnect") await disconnect();
    },
    restoreUnsent: (_, pending, prior) =>
      store.restoreUnsent(
        protocol,
        sessionId,
        { shared: true, project: "test" },
        pending,
        prior,
      ),
    approve: async () => false,
    image: async (id) => ({
      path: join(root, id),
      data: Buffer.from(id).toString("base64"),
      mimeType: "image/png",
    }),
  };
  const connect = () => {
    const rpc =
      protocol === "acp"
        ? new AcpStdioRpc(process.execPath, [exe, fault], root)
        : new StdioRpc(process.execPath, [exe, fault], false, { cwd: root });
    disconnect = async () => {
      rpc.close();
      await rpc.waitForExit();
    };
    return rpc;
  };
  const runtime =
    protocol === "codex"
      ? new CodexRuntime(
          { ...ports, connect: async () => connect() },
          selection,
        )
      : protocol === "acp"
        ? new AcpRuntime(connect, ports, selection, {
            extensions: { nativeRoot: () => process.env[variable]! },
          })
        : new ClaudeRuntime(exe, ports, selection, () => {
            const child = spawnCli(process.execPath, [exe, fault], {
              cwd: root,
            });
            observeChild?.(child);
            disconnect = async () => {
              const done = once(child, "close");
              child.stdin.end();
              await done;
            };
            return child;
          });
  const id = edit ? "modified" : "replacement";
  const request: ModelRequest = {
    sessionId,
    runId: id as ModelRequest["runId"],
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]),
    workspacePath: root,
    tools: [],
    messages: [
      {
        id,
        role: "user",
        content: id,
        createdAt: "",
        previousLinkIds: edit ? ["replacement", "old"] : ["old"],
        attachments: [
          { id, name: id + ".png", size: 10, mimeType: "image/png" },
        ],
      },
    ],
  };
  const events = [];
  for await (const event of runtime.run(replay ? replay(request) : request)) events.push(event);
  return events.at(-1)?.type;
}
it.each(["after-write", "normal", "abort"] as const)(
  "closes the real Claude process before releasing the conversation after %s", async fault => {
    const closed: number[] = [];
    const launched: number[] = [];
    const result = run("claude", fault, false, undefined, child => {
      launched.push(child.pid!);
      child.once("close", () => closed.push(child.pid!));
    });
    if (fault === "normal") expect(await result).toBe("completed");
    else await expect(result).rejects.toThrow();
    expect(launched).toHaveLength(1);
    expect(closed).toEqual(launched);
  },
);
for (const protocol of protocols) {
  it.each(["disconnect", "after-write", "abort", "account-change"] as const)(
    protocol +
      " restores an unsent edit after %s and sends only the new input and attachment on reopen",
    async (fault) => {
      await new ConnectionStore(root).saveConversationBinding(
        protocol,
        sessionId,
        "test",
        previous,
      );
      await expect(run(protocol, fault)).rejects.toThrow();
      expect(await sent()).toEqual([]);
      expect(await load(protocol)).toEqual(previous);
      expect(await run(protocol, "normal", true)).toBe("completed");
      const rows = await sent();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toContain("modified");
      expect(rows[0]).not.toContain("replacement");
      if (protocol === "codex")
        expect(JSON.parse(rows[0]!).params.input).toContainEqual({
          type: "localImage",
          path: join(root, "modified"),
        });
      else
        expect(rows[0]).toContain(Buffer.from("modified").toString("base64"));
      expect(await load(protocol)).toMatchObject({ lastMessageId: "modified" });
    },
    15000,
  );
  it(
    protocol +
      " clears a first unacknowledged local write when the channel closed before dispatch",
    async () => {
      await expect(run(protocol, "disconnect")).rejects.toThrow();
      expect(await sent()).toEqual([]);
      expect(await load(protocol)).toBeUndefined();
    },
  );
  it(
    protocol + " never restores over a newer connection checkpoint",
    async () => {
      await expect(run(protocol, "newer")).rejects.toThrow(/receipt lost/);
      expect(await load(protocol)).toEqual({
        threadId: "other",
        lastMessageId: "other-input",
      });
      expect(await sent()).toEqual([]);
    },
  );
  it(
    protocol +
      " preserves uncertainty if the process exits just after receiving the input",
    async () => {
      await expect(run(protocol, "handover")).rejects.toThrow();
      expect((await load(protocol))?.pending).toBe(true);
      await expect(run(protocol, "normal", true)).rejects.toThrow(
        /unconfirmed/,
      );
      expect(await sent()).toHaveLength(1);
    },
  );
}

async function openNative(agent: "claude" | "kimi" | "droid", chat: string, thread: string | undefined, home = join(root, "home")) {
  const store = new ConnectionStore(root);
  const { id } = await store.save({ name:chat,adapterId:agent,enabled:true,
    authentication:"cli",models:["test"],executable:"fixture" });
  if (thread) await store.saveConversationBinding(id, chat, "p", {
    ...previous, threadId:thread, requireSameThread:true, nativeRoot: home,
  });
  const spawn = vi.fn();
  const adapter = {
    descriptor:{id:agent},
    runtime(_connection:unknown, _input:unknown, ports:RuntimePorts) {
      return agent === "claude"
        ? new ClaudeRuntime(exe, ports, selection, () => {
          spawn();
          return spawnCli(process.execPath,[exe,"normal"],{cwd:root});
        })
        : new AcpRuntime(() => {
          spawn();
          return new AcpStdioRpc(process.execPath,[exe,"normal"],root);
        }, ports, selection, { extensions:{ nativeRoot: () => home } });
    },
  } as unknown as ConnectionAdapter;
  const service = new ConnectionService(store,async()=>{},[adapter]);
  const input = { sessionId:chat as ModelRequest["sessionId"],projectId:"p",workspacePath:root,
    content:"send",selection:{...selection,profileId:id} };
  const runtime = await service.runtime(id,input);
  const start = (signal = AbortSignal.timeout(5000)) => runtime.run({
    sessionId:input.sessionId,runId:chat as ModelRequest["runId"],workspacePath:root,tools:[],
    signal,
    messages:(thread?["old","next"]:["next"]).map(id=>({ id,content:id,role:"user",createdAt:"" })),
  })[Symbol.asyncIterator]();
  return { start,spawn,read:()=>store.loadConversationBinding(id,chat,"p") };
}

it.each(["claude","kimi","droid"] as const)("keeps two different chats from resuming the same %s thread", async agent => {
  vi.stubEnv("CLAUDE_CONFIG_DIR",join(root,"home"));
  const first = await openNative(agent,"chat-a","original");
  const second = await openNative(agent,"chat-b","original");
  const a = first.start(), b = second.start();
  try {
    expect((await a.next()).value).toMatchObject({type:"completed"});
    await expect(b.next()).rejects.toThrow(/active CLI turn/);
    expect(second.spawn).not.toHaveBeenCalled();
    expect(await second.read()).toMatchObject({lastMessageId:"old"});
    expect(await sent()).toHaveLength(1);
  } finally { await a.return?.(); await b.return?.(); }
  const retry = second.start();
  try { expect((await retry.next()).value).toMatchObject({type:"completed"}); }
  finally { await retry.return?.(); }
  expect(await sent()).toHaveLength(2);
});

it.each(["claude","kimi","droid"] as const)("protects a newly allocated %s thread before the next chat resumes it", async agent => {
  vi.stubEnv("CLAUDE_CONFIG_DIR",join(root,"home"));
  const first = await openNative(agent,"chat-a",undefined);
  const a = first.start();
  try {
    expect((await a.next()).value).toMatchObject({type:"completed"});
    const allocated = (await first.read())!.threadId;
    expect(allocated).toBeTruthy();
    const second = await openNative(agent,"chat-b",allocated);
    const b = second.start();
    try { await expect(b.next()).rejects.toThrow(/active CLI turn/); }
    finally { await b.return?.(); }
    expect(await sent()).toHaveLength(1);
  } finally { await a.return?.(); }
});

it.each(["home","agent","thread"] as const)("lets an ACP chat work independently with a different %s", async difference => {
  const first = await openNative("kimi","chat-a","original");
  const second = await openNative(difference === "agent" ? "droid" : "kimi","chat-b",
    difference === "thread" ? "different" : "original",difference === "home" ? join(root,"other") : undefined);
  const a = first.start(), b = second.start();
  try {
    expect((await a.next()).value).toMatchObject({type:"completed"});
    expect((await b.next()).value).toMatchObject({type:"completed"});
    expect(await sent()).toHaveLength(2);
  } finally { await a.return?.(); await b.return?.(); }
});

it.each(["claude","kimi","droid"] as const)("releases the %s thread and chat if startup throws", async agent => {
  vi.stubEnv("CLAUDE_CONFIG_DIR",join(root,"home"));
  const first = await openNative(agent,"chat-a","original");
  first.spawn.mockImplementationOnce(() => { throw new Error("Startup refused"); });
  await expect(first.start().next()).rejects.toThrow(/Startup refused/);
  expect(await sent()).toHaveLength(0);
  expect(await first.read()).toMatchObject({lastMessageId:"old"});
  const next = first.start();
  try { expect((await next.next()).value).toMatchObject({type:"completed"}); }
  finally { await next.return?.(); }
  expect(await sent()).toHaveLength(1);
});

it.each(["claude","kimi","droid"] as const)("releases the %s reservation if the request is cancelled before launch", async agent => {
  vi.stubEnv("CLAUDE_CONFIG_DIR",join(root,"home"));
  const first = await openNative(agent,"chat-a","original");
  await expect(first.start(AbortSignal.abort()).next()).rejects.toThrow();
  expect(first.spawn).not.toHaveBeenCalled();
  const retry = first.start();
  try { expect((await retry.next()).value).toMatchObject({type:"completed"}); }
  finally { await retry.return?.(); }
  expect(await sent()).toHaveLength(1);
});

it("rejects a new ACP session that returns another owner's native id before sending", async () => {
  const first = await openNative("kimi","chat-a","native");
  const second = await openNative("kimi","chat-b",undefined);
  const a = first.start(), b = second.start();
  try {
    expect((await a.next()).value).toMatchObject({type:"completed"});
    await expect(b.next()).rejects.toThrow(/active CLI turn/);
    expect(second.spawn).toHaveBeenCalledOnce();
    expect(await second.read()).toBeUndefined();
    expect(await sent()).toHaveLength(1);
  } finally { await a.return?.(); await b.return?.(); }
});

for (const protocol of protocols) {
  it.each(["content", "attachment", "compiled", "repeat-id", "reply", "changed-prefix", "trimmed"] as const)(
    protocol + " does not redeliver an acknowledged input after reopening with changed %s", async change => {
      expect(await run(protocol, "normal")).toBe("completed");
      const first = await load(protocol);
      const replay = run(protocol,"normal",false,request => {
        const old = request.messages[0]!;
        const different = { ...old, content:"changed" };
        const reply = { id:"response",role:"assistant" as const,content:"already answered",createdAt:"",sourceRunId:request.runId };
        const messages: ModelRequest["messages"] =
          change === "content" ? [different] :
          change === "attachment" ? [{ ...old,attachments:[{ id:"other",name:"new.png",size:5,mimeType:"image/png" }] }] :
          change === "compiled" ? [{ ...different,contextMode:"compiled" }] :
          change === "repeat-id" ? [old,different] :
          change === "changed-prefix" ? [different,reply] :
          change === "trimmed" ? [reply] : [old,reply];
        return { ...request, messages, runId:"new-run" as ModelRequest["runId"] };
      });
      await expect(replay).rejects.toThrow(/delivered|diverged|conflict/);
      expect(await load(protocol)).toEqual(first);
      expect(await sent()).toHaveLength(1);
    });

  it(protocol + " allows a linked replacement with new identity and identical text after restart", async () => {
    await run(protocol,"normal");
    expect(await run(protocol,"normal",true, request => ({
      ...request, messages:request.messages.map(message => ({ ...message, content:"replacement" })),
    }))).toBe("completed");
    expect(await sent()).toHaveLength(2);
    expect(await load(protocol)).toMatchObject({ lastMessageId:"modified" });
  });
}

it.each(protocols)("%s blocks sending after restart with an invalid receipt", async protocol => {
  await new ConnectionStore(root).saveConversationBinding(protocol, sessionId, "test", previous);
  const dir = join(root, "conversation-threads", protocol);
  const path = join(dir, (await readdir(dir))[0]!);
  await writeFile(path, "null");
  await expect.soft(run(protocol, "normal")).rejects.toThrow(/checkpoint/);
  expect.soft(await sent()).toEqual([]);
  expect(await readFile(path, "utf8")).toBe("null");
});
