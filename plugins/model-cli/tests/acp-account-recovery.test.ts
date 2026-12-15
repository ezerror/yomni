import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentConnection, ModelRequest } from "@yomni/contracts";
import { createAdapters } from "../src/adapters/registry";
import { ConnectionStore } from "../src/connection-store";
import type { PluginContext } from "@yomni/contracts/plugin";
import { sessionRecord } from "../src/session-history";
import { ModelCliOwner } from "../src/owner";
import { sessionResume } from "../src/session-history-resume";

const accounts = [
  ["kimi", "KIMI_CODE_HOME"],
  ["kiro", "KIRO_HOME"],
  ["grok", "GROK_HOME"],
  ["opencode", "XDG_DATA_HOME"],
  ["kilo", "XDG_DATA_HOME"],
  ["hermes", "HERMES_HOME"],
  ["cline", "CLINE_DIR"],
  ["qwen-code", "QWEN_HOME"],
  ["copilot", "COPILOT_HOME"],
  ["droid", "FACTORY_HOME_OVERRIDE"],
] as const;
let root: string, executable: string, trace: string;
const sessionId = "chat" as ModelRequest["sessionId"];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "account-recovery-"));
  trace = join(root, "trace");
  executable = join(root, "fake.cjs");
  for (const [, key] of accounts) vi.stubEnv(key, join(root, key, "selected"));
  await writeFile(
    executable,
    `
    const log=o=>require("node:fs").appendFileSync(${JSON.stringify(trace)},JSON.stringify(o)+"\\n");
    log({launch:true});
    if(process.argv[2]==="--version"){console.log("kiro-cli 3.1.0");process.exit(0)}
    const send=data=>console.log(JSON.stringify({jsonrpc:"2.0",...data}));
    let prompt;
    const mode={type:"select",category:"mode",id:"policy",currentValue:"unknown",options:["ask","normal","default"].map(value=>({name:value,value}))};
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const {method,id,params}=JSON.parse(line);
      log({method,sessionId:params?.sessionId,text:params?.prompt?.[0]?.text});
      if(method==="initialize")return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
      if(method==="session/new"||method==="session/load")
        return send({id,result:{sessionId:params.sessionId||String(process.pid),configOptions:[mode]}});
      if(method==="session/set_config_option")return send({id,result:{configOptions:[{...mode,currentValue:params.value}]}});
      if(method==="session/cancel")return setTimeout(()=>send({id:prompt.id,result:{stopReason:"cancelled",
          sessionId:require("node:fs").existsSync("wrong")?"foreign":prompt.params.sessionId,_meta:prompt.params._meta}}),20);
      if(method==="session/prompt"){
        prompt={id,params};
        const text=params.prompt[0].text;
        send({method:"session/update",params:{sessionId:params.sessionId,_meta:params._meta,update:{
          sessionUpdate:"agent_message_chunk",content:{type:"text",text}}}});
        if(!text.includes("first"))send({id,result:{stopReason:"end_turn",_meta:params._meta}});
        return;
      }
      send({id,result:{}});
    });
 `,
  );
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
});
const rows = async () =>
  (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const load = () =>
  new ConnectionStore(root).loadConversationBinding("fixture", sessionId, "p");
it.each([
  ["kimi", "KIMI_CODE_HOME", "", "sessions/repo/original/wire.jsonl"],
  ["kiro", "KIRO_HOME", "sessions/cli", "sessions/cli/original.json"],
  ["grok", "GROK_HOME", "sessions", "sessions/repo/original/summary.json"],
  ["opencode", "XDG_DATA_HOME", "opencode/opencode.db", "opencode/opencode.db"],
] as const)(
  "binds imported %s chats and terminal launches to the original native home",
  async (agent, key, dir, path) => {
    const home = process.env[key]!;
    const signal = new AbortController().signal;
    const store = new ConnectionStore(root);
    const profile = await store.save({
      name: agent,
      adapterId: agent,
      executable,
      authentication: "cli",
      enabled: true,
      models: ["auto"],
    });
    const owner = new ModelCliOwner({
      storagePath: root,
      signal,
      pluginId: "yomni.model-cli",
      services: {
        recordsQuery: {
          call: async (method: string) => (method === "list" ? [] : undefined),
        },
        recordsWrite: { call: async () => {} },
      },
    } as unknown as PluginContext);
    const id = "2ae12329-b984-476f-a819-cb80760f3966";
    const record = sessionRecord(
      agent,
      join(home, dir),
      join(home, path),
      id,
      new Date(),
      { cwd: root, messages: [{ role: "user", text: "question" }] },
    );
    if (agent === "opencode") record.database = true;
    const context = {
      signal,
      workspacePath: root,
      projectId: "p",
      workspaces: [{ path: root, projectId: "p", projectName: "test" }],
      chatSources: (await owner.historyChatSources(signal))!,
    };
    expect(sessionResume(record)?.env).toEqual({ [key]: home });
    const chat = await owner.openHistoryChat(record, true, context);
    expect(
      await store.loadConversationBinding(profile.id, chat, "p"),
    ).toMatchObject({
      threadId: id,
      nativeRoot: home,
      requireSameThread: true,
    });
  },
);
async function run(agent: string, phase: "stop" | "edit" | "next") {
  const connection: AgentConnection = {
    adapterId: agent,
    name: "fixture",
    executable,
    id: "fixture",
    authentication: "cli",
    updatedAt: "",
    enabled: true,
    models: ["auto"],
  };
  const adapter = createAdapters(root, async () => {}).find(
    (a) => a.descriptor.id === agent,
  )!;
  const store = new ConnectionStore(root);
  const runtime = adapter.runtime(
    connection,
    {
      sessionId,
      projectId: "p",
      workspacePath: root,
      selection: {
        profileId: "fixture",
        model: "auto",
        reasoningEffort: "none",
      },
      content: phase,
    },
    {
      load: () => store.loadConversationBinding("fixture", sessionId, "p"),
      save: (_, binding) =>
        store.saveConversationBinding("fixture", sessionId, "p", binding),
      approve: async () => false,
    },
  );
  const controller = new AbortController();
  const messages =
    phase === "stop"
      ? [{ id: "first", content: "first" }]
      : [
          { id: "edited", content: "edited", previousLinkIds: ["first"] },
          ...(phase === "next" ? [{ id: "next", content: "followup" }] : []),
        ];
  let answer = "";
  try {
    for await (const event of runtime.run({
      sessionId,
      runId: phase as ModelRequest["runId"],
      workspacePath: root,
      tools: [],
      messages: messages.map((m) => ({ ...m, createdAt: "", role: "user" })),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    })) {
      if (event.type !== "text-delta") continue;
      answer += event.text;
      if (phase === "stop") controller.abort();
    }
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  }
  if (phase === "stop") expect(controller.signal.aborted).toBe(true);
  return answer;
}

it.each(accounts)(
  "pins %s across stop, process replacement, wrong account, edit and follow-up",
  async (agent, key) => {
    await run(agent, "stop");
    const first = await load();
    expect(first?.pending).toBeFalsy();
    const active = process.env[key]!;
    const before = await rows();
    vi.stubEnv(key, join(root, key, "other"));
    await expect(run(agent, "edit")).rejects.toThrow(/configuration/i);
    expect(await rows()).toEqual(before);
    expect(await load()).toEqual(first);
    vi.stubEnv(key, active);
    expect(await run(agent, "edit")).toContain("edited");
    const changed = await load();
    expect(changed?.threadId).not.toBe(first?.threadId);
    expect(changed?.nativeRoot).toBe(active);
    expect(await run(agent, "next")).toBe("followup");
    const events = await rows();
    expect(events.filter((e) => e.method === "session/cancel")).toHaveLength(1);
    expect(
      events.filter((e) => e.method === "session/load").map((e) => e.sessionId),
    ).toEqual([changed?.threadId]);
    const prompts = events.filter((e) => e.method === "session/prompt");
    expect(prompts).toHaveLength(3);
    expect(prompts[1].text).not.toContain("first");
  },
  12000,
);

it.each(accounts)(
  "keeps %s pending after a foreign stop receipt and never resubmits on edit",
  async (agent) => {
    await writeFile(join(root, "wrong"), "");
    await run(agent, "stop");
    expect((await load())?.pending).toBe(true);
    await expect(run(agent, "edit")).rejects.toThrow(/unconfirmed/i);
    expect(
      (await rows()).filter((e) => e.method === "session/prompt"),
    ).toHaveLength(1);
  },
  10000,
);
