import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelRequest, AgentConnection } from "@yomni/contracts";
import { createAdapters } from "../src/adapters/registry";
import type { ThreadBinding } from "../src/adapter";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "acp-vendor-"));
  vi.stubEnv("KIMI_CODE_NO_AUTO_UPDATE", "caller");
  vi.stubEnv("KILO_ENABLE_QUESTION_TOOL", "caller");
  vi.stubEnv("KIRO_HOME", join(root, "local Kiro"));
  vi.stubEnv("GROK_HOME", join(root, "local Grok"));
  vi.stubEnv("XAI_API_KEY", "");
  vi.stubEnv("OPENCODE_CLIENT", "terminal");
  vi.stubEnv("OPENCODE_ENABLE_QUESTION_TOOL", "parent");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const v3 = ["acp", "--agent-engine", "v3", "--auth-method", "cli"];
const list = ["chat", "--list-models", "--format", "json"];
async function agent(adapterId: string, version: string, listing?: unknown) {
  const executable = join(root, "fixture.cjs");
  const log = join(root, "launches");
  await writeFile(executable, `
    const argv = process.argv.slice(2);
    const append = data => require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(data)+"\\n");
    const send = data => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...data})+"\\n");
    append({argv, kimi:process.env.KIMI_CODE_NO_AUTO_UPDATE, kilo:process.env.KILO_ENABLE_QUESTION_TOOL, home:process.env.KIRO_HOME,
      client:process.env.OPENCODE_CLIENT, question:process.env.OPENCODE_ENABLE_QUESTION_TOOL});
    if (argv[0] === "models") { console.log(${JSON.stringify(listing ?? "")}); process.exit(0); }
    if (argv[0] === "--version") { console.log(${JSON.stringify(version)}); process.exit(0); }
    if (argv[0] === "chat") { console.log(${JSON.stringify(JSON.stringify(listing ?? {}))}); process.exit(0); }
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const {id,method,params} = JSON.parse(line);
      if (argv[0] === "agent") {
        append({method,session:params?.sessionId,auth:params?.methodId,meta:params?._meta,reply:JSON.parse(line).result});
        const modelState={currentModelId:"auto",availableModels:[{modelId:"auto",name:"Grok",_meta:{
          supportsReasoningEffort:true,reasoningEffort:"high",
          reasoningEfforts:["low",{value:"high",id:"thorough",label:"Thorough"}]
        }}]};
        if (method==="initialize") return send({id,result:{
          protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}},
          authMethods:[{id:"cached_token"},{id:"xai.api_key"}],
          _meta:${JSON.stringify(version)} === "fallback" ? {} : {modelState}
        }});
        if (method==="x.ai/models/list") return send({id,result:{result:modelState}});
        if (method==="session/prompt") {
          global.prompt=id;
          if (${JSON.stringify(version)} === "background") {
            const update = body => send({method:"_x.ai/session_notification", params:{
              sessionId:params.sessionId, _meta:params._meta, update:body,
            }});
            update({sessionUpdate:"subagent_spawned",subagent_id:"child",parent_prompt_id:params._meta.promptId});
            send({id,result:{stopReason:"end_turn",_meta:params._meta}});
            return setTimeout(()=> update({sessionUpdate:"subagent_finished",subagent_id:"child",
              status:"completed",output:params.prompt[0].text}), 25);
          }
          send({method:"session/update",params:{sessionId:"sess_local",_meta:{promptId:"prior"},update:{
            sessionUpdate:"agent_message_chunk",content:{type:"text",text:"stale"}
          }}});
          send({method:"session/update",params:{sessionId:"sess_local",_meta:params._meta,update:{
            sessionUpdate:"agent_message_chunk",content:{type:"text",text:"live"}
          }}});
          return send({id:0,method:"_x.ai/ask_user_question",params:{sessionId:"sess_local",toolCallId:"t1",
            questions:[{question:"Pick",options:[{label:"one"}]}]}});
        }
        if (id===0 && !method) return send({id:global.prompt,result:{stopReason:"end_turn"}});
      } else append({method,session:params?.sessionId});
      if (method==="initialize") return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
      if (method==="session/new") return send({id,result:{sessionId:"sess_local",
        models:{currentModelId:"auto",availableModels:[{modelId:"auto",name:"Auto"}]}}});
      if (method==="session/load") return send({id,result:{}});
      if (method==="session/prompt") {
        send({method:"session/update",params:{sessionId:"sess_local",update:{
          sessionUpdate:"agent_message_chunk",content:{type:"text",text:"answer"}
        }}});
        return send({id,result:{stopReason:"end_turn"}});
      }
      send({id,result:{}});
    });
  `);
  const adapter = createAdapters(root, async () => {}).find(a => a.descriptor.id === adapterId)!;
  const connection: AgentConnection = {
    adapterId, name: "local", id: "test", executable, authentication: "cli", updatedAt: "",
    enabled: true, models: ["auto"],
  };
  const sessionId = "session" as ModelRequest["sessionId"];
  let binding: ThreadBinding | undefined;
  const run = async (followup = false) => {
    const runtime = adapter.runtime(connection, {
      sessionId, projectId: "test", content: "sample", selection: { profileId: "test", model: "auto", reasoningEffort: "none" },
    }, {
      load: async () => binding, save: async (_id, value) => { binding = value; }, approve: async () => false,
      ask: async () => ({ kind:"answers", answers:[{ questionId:"q1", optionIds:[], other:"custom" }] }),
    });
    const events = [];
    for await (const e of runtime.run({
      sessionId, runId: "run" as ModelRequest["runId"], workspacePath: root,
      tools: [], signal: AbortSignal.timeout(5_000),
      messages: (followup ? ["one", "two"] : ["one"]).map(id => ({ id, createdAt: "", role: "user", content: id })),
    })) events.push(e);
    expect(events.at(-1)?.type).toBe("completed");
    return events;
  };
  return {
    run, inspect: (purpose?: "model-options") => adapter.inspect(connection, undefined, purpose),
    rows: async () => (await readFile(log, "utf8")).trim().split("\n").map(row => JSON.parse(row)),
  };
}

it("keeps the registered Grok transport open for trailing replies on new and restored sessions", async () => {
  const test = await agent("grok", "background");
  for (const followup of [false, true]) {
    const events = await test.run(followup);
    expect(events.filter(e => e.type === "external-tool")).toMatchObject([
      {name:"subAgent",status:"running"},
      {name:"subAgent",status:"completed",output:followup ? "two" : "user: one"},
    ]);
  }
  expect((await test.rows()).filter(r => r.method === "session/load")).toHaveLength(1);
});

it.each(["initialize", "fallback"])("uses Grok's session-free %s model list and configured effort IDs", async method => {
  const test = await agent("grok", method);
  const info = await test.inspect();
  expect(info.models).toMatchObject([{ id:"auto", name:"Grok", images:true, reasoningOptions:[
    {id:"low",label:"Low"}, {id:"thorough",label:"Thorough",isDefault:true},
  ] }]);
  const rows = await test.rows();
  expect(rows[0].argv).toEqual(["agent", "stdio"]);
  expect(rows.slice(1).map(r => r.method)).toEqual(["initialize", "authenticate",
    ...(method === "fallback" ? ["x.ai/models/list"] : [])]);
  expect(rows[2].auth).toBe("cached_token");
});

it("binds Grok questions to the active prompt and resumes without stale replay", async () => {
  vi.stubEnv("XAI_API_KEY", "synthetic");
  const test = await agent("grok", "initialize");
  for (const followup of [false, true]) {
    const events = await test.run(followup);
    expect(events.filter(e => e.type === "text-delta").map(e => e.text)).toEqual(["live"]);
  }
  const rows = await test.rows();
  expect(rows.filter(r => r.auth).map(r => r.auth)).toEqual(["xai.api_key", "xai.api_key"]);
  expect(rows.filter(r => r.method === "session/load").map(r => r.session)).toEqual(["sess_local"]);
  const turns = rows.filter(r => r.method === "session/prompt");
  expect(new Set(turns.map(t => t.meta.promptId)).size).toBe(2);
  expect(turns.every(t => t.meta.promptId && t.meta.promptId === t.meta.requestId)).toBe(true);
  expect(rows.filter(r => r.reply).map(r => r.reply)).toEqual(Array(2).fill({
    outcome:"accepted", answers:{Pick:"Other"}, annotations:{Pick:{notes:"custom"}},
  }));
});

it.each([
  ["kiro-cli 3.1.0", v3], ["kiro-cli 3.11.2 (stable)", v3], ["kiro-cli 4.0.0", v3],
  ["kiro-cli 2.31.0", ["acp"]], ["kiro-cli 3.0.9", ["acp"]], ["unknown", ["acp"]],
] as const)("uses the compatible Kiro engine for %s at first prompt and load", async (version, expected) => {
  const test = await agent("kiro", version);
  await test.run();
  await test.run(true);
  const rows = await test.rows();
  const starts = rows.filter(r => r.argv?.[0] === "acp");
  expect(starts.map(r => r.argv)).toEqual([expected, expected]);
  expect(starts.every(r => r.home === process.env.KIRO_HOME)).toBe(true);
  expect(rows.filter(r => r.method === "session/new")).toHaveLength(1);
  expect(rows.filter(r => r.method === "session/load")).toEqual([{ method: "session/load", session: "sess_local" }]);
  expect(rows.filter(r => r.method === "session/prompt")).toHaveLength(2);
});

it("lists Kiro V3 models without creating a disposable ACP chat or guessing efforts", async () => {
  const test = await agent("kiro", "kiro-cli 3.1.0", {
    models: [{ model_id: "auto" }, { model_id: "claude-sonnet-4-5", model_name: "claude-sonnet-4-5" }],
    default_model: "auto",
  });
  const result = await test.inspect();
  expect(result.models.map(m => [m.id, m.name, m.reasoningEfforts])).toEqual([
    ["auto", "Auto", []], ["claude-sonnet-4-5", "Claude Sonnet 4.5", []],
  ]);
  expect((await test.rows()).map(r => r.argv)).toEqual([["--version"], list]);
});

it("falls back to the V3 handshake for an invalid listing, never loading a partial catalog", async () => {
  const test = await agent("kiro", "kiro-cli 3.2.0", { models: [{ model_id: "partial" }, { id: "bad" }] });
  expect((await test.inspect()).models.map(m => m.id)).toEqual(["auto"]);
  expect((await test.rows()).flatMap(r => r.argv ? [r.argv] : [])).toEqual([["--version"], list, v3]);
});

it("uses the live Kiro model options on demand even when listing is available", async () => {
  const test = await agent("kiro", "kiro-cli 3.2.0", { models: [{ model_id: "catalog-only" }] });
  expect((await test.inspect("model-options")).models.map(m => m.id)).toEqual(["auto"]);
  expect((await test.rows()).flatMap(r => r.argv ? [r.argv] : [])).toEqual([["--version"], v3]);
});

it.each(["1.18.31","2.0.21","unknown","1.0.0"])("selects the OpenCode catalog for %s without changing the parent", async version => {
  const useListing = version === "1.18.31";
  const listing = [
    "diagnostic line", "cloud/first", JSON.stringify({name:"First", variants:{high_effort:{},default:{}}}, null, 2),
    "cloud/second", JSON.stringify({name:"Second", variants:{low:{},high:{}}}, null, 2),
    "cloud/first", "{}", "local/third", "{}",
  ].join("\r\n");
  const test = await agent("opencode", version, useListing ? listing : "no valid models");
  const info = await test.inspect();
  await test.run();
  const starts = (await test.rows()).filter(r => r.argv);
  expect(starts.map(r=>r.argv)).toEqual([["--version"], ...(version.startsWith("1.") ? [["models","--verbose"]] : []),
    ...(useListing ? [] : [["acp"]]), ["acp"]]);
  expect(starts.every(r=>r.client === "acp" && r.question === "false")).toBe(true);
  expect(process.env.OPENCODE_CLIENT).toBe("terminal");
  expect(process.env.OPENCODE_ENABLE_QUESTION_TOOL).toBe("parent");
  if (useListing) {
    expect(info.models.map(m=>m.id)).toEqual(["cloud/first","cloud/second","local/third"]);
    expect(info.models[0]).toMatchObject({name:"cloud/First",reasoningOptions:[
      {id:"high_effort",label:"High Effort"},{id:"default",label:"Default",isDefault:true},
    ]});
    expect(info.models[1]?.reasoningOptions?.map(o=>[o.id,!!o.isDefault])).toEqual([
      ["low",true],["high",false],["default",false],
    ]);
  } else {
    expect(info.models.map(m=>m.id)).toEqual(["auto"]);
  }
});

it("uses Kilo's model catalog without creating a session or leaking OpenCode flags",async()=>{
  const test=await agent("kilo","",["cloud/large",JSON.stringify({name:"Large",variants:{deep:{},default:{}}})].join("\n"));
  const info=await test.inspect();
  expect(info.models.map(model=>model.id)).toEqual(["cloud/large"]);
  expect(info.models[0]?.reasoningOptions?.map(row=>row.id)).toEqual(["deep","default"]);
  expect(await test.rows()).toMatchObject([{argv:["models","--verbose"],kilo:"false",client:"terminal"}]);
  await test.inspect("model-options");
  expect((await test.rows()).filter(row=>row.method==="session/new")).toHaveLength(1);
});
it.each([["kimi", "1", "caller"], ["kilo", "caller", "false"], ["opencode", "caller", "caller"]])(
  "scopes %s startup flags to its own inspection and prompt processes", async (id, kimi, kilo) => {
    const test = await agent(id!, "");
    await test.inspect();
    await test.run();
    const starts = (await test.rows()).filter(r => r.argv && !(id === "opencode" && r.argv[0] === "--version"));
    if (id !== "opencode") expect(starts.every(r => r.client === "terminal" && r.question === "parent")).toBe(true);
    expect(starts.map(r => [r.argv, r.kimi, r.kilo])).toEqual([
      ...(id==="kilo"?[[["models","--verbose"],kimi,kilo]]:[]),
      [["acp"], kimi, kilo], [["acp"], kimi, kilo],
    ]);
    expect(process.env.KIMI_CODE_NO_AUTO_UPDATE).toBe("caller");
    expect(process.env.KILO_ENABLE_QUESTION_TOOL).toBe("caller");
  });
