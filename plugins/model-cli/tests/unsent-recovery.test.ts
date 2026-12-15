import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelRequest } from "@yomni/contracts";
import type { RuntimePorts, ThreadBinding } from "../src/adapter";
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

async function run(protocol: Protocol, fault: Fault, edit = false) {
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
  for await (const event of runtime.run(request)) events.push(event);
  return events.at(-1)?.type;
}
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
