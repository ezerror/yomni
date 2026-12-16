import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentConnection, AgentEvent, ModelRequest } from "@yomni/contracts";
import { pickerModelIds, resolveCliModelVariant } from "@yomni/model-catalog";
import type { RuntimePorts, ThreadBinding } from "../src/adapter";
import { antigravityNotice, executorFailure } from "../src/protocols/antigravity-notices";
import { createAdapters } from "../src/adapters/registry";
import { ConnectionStore } from "../src/connection-store";
import { ConnectionService } from "../src/connection-service";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "agy-acp "));
  vi.stubEnv("AGY_CLI_DISABLE_AUTO_UPDATE", "parent");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
});

const levels = ["low", "medium", "high"];
const variants = levels.map(level => ({ modelId: "argon-" + level, name: "Argon (" + level + ")" }));
const list = [...variants, { modelId: "flash", name: "Flash" },
  { modelId: "flash-low", name: "Flash (Low)" }, { modelId:"solo-medium", name:"Solo (Medium)" }];
const config = [
  { id:"m", type:"select", category:"model", currentValue:"flash", options:[
    {value:"argon",name:"Argon"}, {value:"flash",name:"Flash"}, {value:"flash-low",name:"Flash (Low)"},
  ] },
  { id:"e", type:"select", category:"thought_level", currentValue:"high",
    options: levels.map(value => ({ value, name:value })) },
];
const live = { models: { currentModelId:"flash", availableModels:list }, configOptions:config };
const interaction = { id:0, method:"session/request_permission", params:{ sessionId:"stable",
  toolCall:{toolCallId:"interaction_123",title:"Choose a color"},
  options:[{optionId:"red",kind:"allow_once",name:"Red"},{optionId:"blue",kind:"allow_once",name:"Blue"}],
} };
function update(data: object, sessionId = "stable") {
  return { method:"session/update", params:{sessionId, update:data} };
}
async function fixture(messages: object[] = [], state: object = live, error?: object,
    deferred?: { end: string; onLoad: object[] }) {
  const executable = join(root, "agy.cjs");
  const path = join(root, "trace");
  const menuFile = join(root, "models.json");
  await writeFile(menuFile, JSON.stringify(state));
  await writeFile(executable, `
    const trace = data => require("node:fs").appendFileSync(${JSON.stringify(path)}, JSON.stringify(data)+"\\n");
    trace({args:process.argv.slice(2), env:process.env.AGY_CLI_DISABLE_AUTO_UPDATE});
    const send = data => console.log(JSON.stringify({jsonrpc:"2.0",...data}));
    const state = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(menuFile)}, "utf8"));
    const frames = ${JSON.stringify(messages)};
    let prompt, resumed;
    const deferred = ${JSON.stringify(deferred ?? null)};
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const row=JSON.parse(line);
      trace(row);
      const {id,method}=row;
      if(method==="initialize") return send({id,result:{protocolVersion:1,agentCapabilities:{
        loadSession:true, promptCapabilities:{image:true}
      }}});
      if(method==="session/load") resumed = true;
      if(method==="session/new" || method==="session/load") return send({id,result:{sessionId:"stable",...state}});
      if(method==="session/prompt") {
        prompt=id;
        (deferred && resumed ? deferred.onLoad : frames).forEach(send);
        if (deferred && !resumed) {
          const timer = setInterval(() => {
            if (!require("node:fs").existsSync(deferred.end)) return;
            clearInterval(timer);
            send({id, result:{ stopReason:"end_turn" }});
          }, 15);
          return;
        }
        const error = ${JSON.stringify(error ?? null)};
        if(error) return send({id,error});
        if(frames.some(f=>f.id!==undefined)) return;
      }
      if(!method || method==="session/prompt") return send({id:prompt,result:{stopReason:"end_turn"}});
      send({id,result:{}});
    });
  `);
  const adapter = createAdapters(root, async () => {}).find(a => a.descriptor.id === "antigravity");
  if (!adapter) throw new Error("No Antigravity chat adapter");
  const connection: AgentConnection = {id:"test",name:"Antigravity",adapterId:"antigravity",
    authentication:"cli",enabled:true,models:["flash"],executable,updatedAt:""};
  const sessionId = "chat" as ModelRequest["sessionId"];
  let binding: ThreadBinding | undefined;
  const saved: ThreadBinding[] = [];
  const events: AgentEvent[] = [];
  const approve = vi.fn(async () => false);
  const diagnostic = vi.fn();
  const run = async (model = "flash", effort?: string, ask?: RuntimePorts["ask"], allow = false) => {
    const runtime = adapter.runtime(connection, {projectId:"test",sessionId,content:"one",
      selection:{profileId:"test",model,reasoningEffort:"none",...(effort && {cliReasoning:effort})}},
    { load:async()=>binding, save:async(_, value)=>{binding=value;saved.push(value);},
      approve, diagnostic, ...(ask && {ask}) });
    for await (const event of runtime.run({ sessionId, runId:"run" as ModelRequest["runId"], workspacePath:root,
      tools:[],signal:AbortSignal.timeout(5000), ...(allow && {workspaceGuard:"allow" as const}),
      messages:(binding ? ["one","two"] : ["one"]).map(id=>({id,role:"user",content:id,createdAt:""})),
    })) events.push(event);
  };
  return { run, saved, events, approve, diagnostic, adapter, connection, inspect:()=>adapter.inspect(connection),
    rows:async()=> (await readFile(path,"utf8")).trim().split("\n").map(s=>JSON.parse(s)) };
}

it("discovers live models and levels without switching the probe's model", async () => {
  const test = await fixture();
  const info = await test.inspect();
  expect(info.models.map(m=>m.id)).toEqual(["argon","flash","flash-low"]);
  expect(info.models[0]?.reasoningOptions?.map(o=>o.id)).toEqual(levels);
  expect(info.models[1]?.reasoningOptions?.find(o=>o.isDefault)?.id).toBe("high");
  expect(info.models[2]?.reasoningOptions).toEqual([]);
  expect(info.models.every(m=>m.images)).toBe(true);
  const rows = await test.rows();
  expect(rows[0]).toEqual({args:["acp"],env:"true"});
  expect(rows.slice(1).map(row=>row.method)).toEqual(["initialize","session/new"]);
  expect(process.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("parent");
});

it("publishes a live ACP menu to the owning profile, keeps it across shorter probes, and retires it on removal",async()=>{
  const test=await fixture();
  const store=new ConnectionStore(root);
  const service=new ConnectionService(store,async()=>{},[test.adapter]);
  const observed=vi.fn();
  service.onLiveModelsChanged=observed;
  const short=[{id:"flash",name:"Flash",reasoningEfforts:[]}];
  const probe={connected:true,account:{state:"connected" as const,label:"Test",managed:false},models:short};
  await store.syncLaunchConnection(undefined,{...test.connection,launchManaged:true},probe,0);
  const models=async()=> (await service.profiles())[0]?.models;
  expect(await models()).toEqual(["flash"]);
  await test.run();
  expect(observed).toHaveBeenCalledOnce();
  expect(await models()).toEqual(["argon","flash","flash-low"]);
  await test.run();
  expect(observed).toHaveBeenCalledOnce();
  // A smaller account response from the same installation is not an upgrade.
  await writeFile(join(root, "models.json"), JSON.stringify({
    models:{currentModelId:"flash",availableModels:[{modelId:"flash",name:"Flash Next"}]},
  }));
  expect((await service.inspect("test")).models.map(m=>m.name)).toEqual(["Flash Next","Argon","Flash (Low)"]);
  expect(await models()).toEqual(["flash","argon","flash-low"]);
  expect((await store.metadata("test"))?.models.map(m=>m.id)).toEqual(["flash"]);
  await service.invalidateAccount("test");
  expect(await models()).toEqual(["flash"]);
});

it("replaces a live ACP menu when the same command now runs a new installation", async () => {
  const test = await fixture();
  await test.run();
  expect(test.adapter.listings?.models(test.connection)?.map(m => m.id)).toEqual(["argon","flash","flash-low"]);
  const executable = test.connection.executable;
  const script = await readFile(executable, "utf8");
  await writeFile(executable, script + "\n// newer installation");
  await writeFile(join(root, "models.json"), JSON.stringify({
    models: {currentModelId:"flash", availableModels:[{modelId:"flash", name:"Flash Next"}]},
  }));
  expect(test.adapter.listings?.models(test.connection)).toBeUndefined();
  expect((await test.inspect()).models.map(m => m.name)).toEqual(["Flash Next"]);
  expect(test.adapter.listings?.models(test.connection)?.map(m => m.id)).toEqual(["flash"]);
});

it("folds level-only choices and applies the selected variant on legacy servers", async () => {
  const test = await fixture([], {models:live.models});
  expect((await test.inspect()).models.map(m=>m.id)).toEqual(["argon","flash","flash-low","solo-medium"]);
  await test.run("argon","medium");
  expect((await test.rows()).find(r=>r.method==="session/set_model")?.params.modelId).toBe("argon-medium");
});

it("converts a saved level ID on new and restored sessions but preserves explicit model IDs", async () => {
  const test = await fixture();
  await test.run("argon-medium");
  await test.run("flash-low");
  const rows = await test.rows();
  expect(rows.filter(r=>r.method==="session/set_config_option").map(r=>r.params.value)).toEqual(["argon","medium","flash-low"]);
  expect(rows.filter(r=>r.method==="session/load").length).toBe(1);
  expect(rows.filter(r=>r.method==="session/prompt")[1].params.prompt).toEqual([{type:"text",text:"two"}]);
});

it("does not deliver a prompt for a stale unsupported level", async () => {
  const test = await fixture();
  await expect(test.run("argon-medium","max")).rejects.toThrow(/level|model/i);
  expect((await test.rows()).some(r=>r.method==="session/prompt")).toBe(false);
});

it.each(["picked","cancel","free","unknown","missing"])("keeps interaction permissions as questions in full access (%s)", async mode => {
  const test = await fixture([interaction]);
  const ask = vi.fn<NonNullable<RuntimePorts["ask"]>>(async () => mode==="cancel" ? null : ({
    kind:"answers", answers:[{questionId:"q1", optionIds:[mode==="unknown" ? "o3":"o2"], ...(mode==="free" && {other:"more"})}],
  }));
  await test.run("flash",undefined,mode==="missing" ? undefined : ask,true);
  expect(test.approve).not.toHaveBeenCalled();
  if (mode!=="missing") expect(ask.mock.calls[0]?.[1][0]).toMatchObject({question:"Choose a color",options:[{label:"Red"},{label:"Blue"}]});
  expect((await test.rows()).find(r=>r.id===0)?.result?.outcome).toEqual(
    mode==="picked" ? {outcome:"selected",optionId:"blue"} : {outcome:"cancelled"});
});

it("uses the actual field title on question-count forms", async () => {
  const test = await fixture([{id:0,method:"elicitation/create",params:{mode:"form",message:"The agent has a question.",
    requestedSchema:{properties:{color:{type:"string",title:"Color?"}},required:["color"]}}}]);
  const ask = vi.fn<NonNullable<RuntimePorts["ask"]>>(async () => null);
  await test.run("flash",undefined,ask);
  expect(ask.mock.calls[0]?.[1][0]?.question).toBe("Color?");
});

it("leaves ordinary permissions on the approval path and refuses an unavailable option", async () => {
  const test = await fixture([{...interaction, params:{...interaction.params,toolCall:{toolCallId:"shell_123"}}}]);
  const ask = vi.fn<NonNullable<RuntimePorts["ask"]>>(async () => null);
  await test.run("flash",undefined,ask);
  expect(ask).not.toHaveBeenCalled();
  expect(test.approve).toHaveBeenCalledOnce();
  expect((await test.rows()).find(r=>r.id===0)?.result.outcome).toEqual({outcome:"cancelled"});
});

it.each(["snake","camel","pascal"])("maps %s command fields without hiding a nonzero exit", async style => {
  const rawInput = style==="snake" ? {command_line:"sample",working_dir:"repo"} :
    style==="camel" ? {commandLine:"sample",workingDir:"repo"} : {CommandLine:"sample",WorkingDirectory:"repo"};
  const rawOutput = style==="snake" ? {combined_output:"oops",exit_code:2} : {combinedOutput:"oops",exitCode:2};
  const test = await fixture([update({sessionUpdate:"tool_call",kind:"execute",toolCallId:"run",title:"sample",
    status:"completed",rawInput,rawOutput})]);
  await test.run();
  expect(test.events[0]).toMatchObject({type:"external-tool",name:"execute",input:{command:"sample",cwd:"repo"},
    commandOutcome:{exitCode:2},output:"oops",status:"failed"});
});

const keyRejected = "⚠ agent executor error: generating and executing: Error 400, Message: API key not valid., Status: INVALID_ARGUMENT, Details: [reason:API_KEY_INVALID private-debug]";
const chunk = (text: string, sessionId = "stable") => update({
  sessionUpdate:"agent_message_chunk",content:{type:"text",text},
}, sessionId);

const exhausted = "generating and executing: RESOURCE_EXHAUSTED (code 429): Individual quota reached.";

it("keeps a successful answer quoting the quota message", async () => {
  const test = await fixture([chunk(exhausted)]);
  await test.run();
  expect(test.events).toEqual([{ type: "text-delta", text: exhausted }, { type: "completed" }]);
  expect(test.diagnostic).not.toHaveBeenCalled();
});

it.each([exhausted, { message: exhausted }])("identifies quota exhaustion on a failed ACP prompt (%j)", async data => {
  const test = await fixture([], live, { code: -32001, message: "private-debug", data });
  await expect(test.run()).rejects.toThrow("MODEL_CONNECTION_RATE_LIMIT");
  expect(test.saved.map(s => !!s.pending)).toEqual([true]);
  expect(test.diagnostic).toHaveBeenCalledWith({
    level: "error", operation: "cli.antigravity.rate-limit", status: 429, code: "MODEL_CONNECTION_RATE_LIMIT",
  }, "chat");
  expect(JSON.stringify(test.diagnostic.mock.calls)).not.toContain("private-debug");
});

it.each([
  ["⚠ agent executor error: " + exhausted, "rate-limit", "MODEL_CONNECTION_RATE_LIMIT", 429],
  [keyRejected + "\n","auth.key","MODEL_CONNECTION_AUTH",400],
  [keyRejected.replace("API_KEY_INVALID","API_KEY_EXPIRED"),"auth.key","MODEL_CONNECTION_AUTH",400],
  ["⚠ agent executor error: Error 403, Message: Please use API Key, Status: PERMISSION_DENIED","auth","MODEL_CONNECTION_AUTH",403],
  ["⚠ agent executor error: Error 429, Message: too many, Status: RESOURCE_EXHAUSTED","rate-limit","MODEL_CONNECTION_RATE_LIMIT",429],
  ["⚠ agent executor error: Error 500, Message: outage, Status: UNAVAILABLE","provider","MODEL_CONNECTION_UNAVAILABLE",500],
  ["⚠ UNAUTHENTICATED (code 401): expired","auth","MODEL_CONNECTION_AUTH",401],
  ["API key not valid. Please pass a valid API key.","auth.key","MODEL_CONNECTION_AUTH",undefined],
  ["Agent execution error: failed to create Gemini client: failed to find default credentials","auth","MODEL_CONNECTION_AUTH",undefined],
  ["Agent connection was lost and could not be re-established: Failed to rebuild agent: private-debug\nnext line","session-lost","MODEL_CONNECTION_UNAVAILABLE",undefined],
  ["⚠ agent executor error: unclassified private-debug","executor","MODEL_CONNECTION_UNAVAILABLE",undefined],
] as const)("does not present a failure notification as a successful end_turn (%s)", async (text, kind, code, status) => {
  const test = await fixture([chunk(text)]);
  await expect(test.run()).rejects.toThrow(code);
  expect(test.events).toEqual([]);
  expect(test.diagnostic).toHaveBeenCalledTimes(1);
  expect(test.diagnostic).toHaveBeenCalledWith({level:"error",operation:"cli.antigravity."+kind,code,
    ...(status && {status})},"chat");
  expect(test.saved.map(row=>!!row.pending)).toEqual([true,false]);
  expect((await test.rows()).filter(row=>row.method==="session/prompt")).toHaveLength(1);
});

it("separates provider retries from the answer without resending", async () => {
  const retry = "⚠ Model produced invalid output.";
  const test = await fixture([chunk(retry),chunk(retry),chunk("final")]);
  await test.run();
  expect(test.events.map(e=>e.type)).toEqual(["activity-message","activity-message","text-delta","completed"]);
  expect(test.events[0]).toMatchObject({id:"provider-retry:1"});
  expect(test.events[1]).toMatchObject({id:"provider-retry:1"});
  expect(test.events[2]).toMatchObject({text:"final"});
  expect((await test.rows()).filter(row=>row.method==="session/prompt")).toHaveLength(1);
});

it("ignores replay or foreign notices and preserves ordinary replies quoting an error", async () => {
  const replay = chunk(keyRejected);
  const test = await fixture([chunk(keyRejected,"different"), {...replay,params:{...replay.params,_meta:{isReplay:true}}},
    chunk("Explaining " + keyRejected),chunk("final")]);
  await test.run();
  expect(test.events).toEqual([{type:"text-delta",text:"Explaining " + keyRejected},
    {type:"text-delta",text:"final"},{type:"completed"}]);
  expect(test.diagnostic).not.toHaveBeenCalled();
});

it.each([
  ["Cloud Code Assist API error (429): {\"error\":{\"message\":\"private-debug\"}}","MODEL_CONNECTION_RATE_LIMIT"],
  ["Session not found: stable","MODEL_CONNECTION_UNAVAILABLE"],
  ["Failed to rebuild agent: private-debug","MODEL_CONNECTION_UNAVAILABLE"],
])("redacts provider RPC failures without confirming delivery (%s)", async (data, code) => {
  const test = await fixture([], live, {code:-32001,message:"private-debug",data});
  await expect(test.run()).rejects.toThrow(code);
  expect(test.saved.map(s=>!!s.pending)).toEqual([true]);
  expect(test.diagnostic).toHaveBeenCalledOnce();
  expect(JSON.stringify(test.diagnostic.mock.calls)).not.toContain("private-debug");
});

it("does not confirm a failure notice when the matching end_turn receipt is absent", async () => {
  const test = await fixture([chunk(keyRejected)], live, {code:-32001,message:"unconfirmed"});
  await expect(test.run()).rejects.toThrow("MODEL_CONNECTION_AUTH");
  expect(test.saved.map(s=>!!s.pending)).toEqual([true]);
  expect(test.events).toEqual([]);
});

const neon = "gemini-4-neon";
const familyMenu = {
  models: {
    currentModelId: neon + "-medium",
    availableModels: [
      ...["high", "medium", "low"].map(level => ({
        modelId: neon + "-" + level, name: "Gemini 4 Neon (" + level + ")",
      })),
      { modelId: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
    ],
  },
};

async function listedConnection() {
  const test = await fixture([], familyMenu);
  const store = new ConnectionStore(root);
  const service = new ConnectionService(store, async () => {}, [test.adapter]);
  await store.syncLaunchConnection(undefined, { ...test.connection, launchManaged: true }, await test.inspect(), 0);
  return { test, service, store };
}

it("projects a saved variant into its listed family without splitting a single model", async () => {
  const { service, store } = await listedConnection();
  const [profile] = await service.profiles();
  expect(profile?.models).toEqual([neon, "gpt-oss-120b-medium"]);
  const saved = { profileId: "test", model: neon + "-high", reasoningEffort: "none" as const };
  const current = resolveCliModelVariant(profile, saved);
  expect(current).toEqual({ ...saved, model: neon, cliReasoning: "high" });
  expect(pickerModelIds(profile!, current)).toEqual([neon, "gpt-oss-120b-medium"]);
  expect(resolveCliModelVariant(profile, { ...saved, cliReasoning: "low" })).toEqual({
    ...current, cliReasoning: "low",
  });
  for (const model of ["gpt-oss-120b-medium", "gemini-9-ultra-high"]) {
    const selected = { ...saved, model };
    expect(resolveCliModelVariant(profile, selected)).toBe(selected);
    expect(pickerModelIds(profile!, selected)).toContain(model);
  }
  const variant = await service.modelOptions("test", neon + "-high");
  expect(variant.id).toBe(neon);
  expect(variant.reasoningOptions?.map(option => [option.id, option.variantModelId])).toEqual([
    ["low", neon + "-low"], ["medium", neon + "-medium"], ["high", neon + "-high"],
  ]);
  expect(profile?.modelConfigurations?.[neon]?.cliReasoningOptions).toEqual(variant.reasoningOptions);
  expect((await service.modelOptions("test", "gpt-oss-120b-medium")).id).toBe("gpt-oss-120b-medium");
  await expect(service.modelOptions("test", "gemini-9-ultra-high")).rejects.toThrow("disabled");
  expect((await store.get("test", false)).models).toEqual([neon, "gpt-oss-120b-medium"]);
});

it("sends the saved level and a manual override across a real ACP reload with no earlier prompt", async () => {
  const { service, test } = await listedConnection();
  const saved = Object.freeze({ profileId: "test", model: neon + "-high", reasoningEffort: "none" as const });
  const sessionId = "neon-chat" as ModelRequest["sessionId"];
  for (const [i, selection] of [saved, { ...saved, cliReasoning: "low" }].entries()) {
    const runtime = await service.runtime("test", {
      projectId: "test", sessionId, content: i ? "two" : "one", workspacePath: root, selection,
    });
    const events: AgentEvent[] = [];
    for await (const event of runtime.run({
      sessionId, runId: ("neon-" + i) as ModelRequest["runId"], workspacePath: root,
      tools: [], signal: AbortSignal.timeout(7000),
      messages: (i ? ["one", "two"] : ["one"]).map(id => ({ id, role: "user", content: id, createdAt: "" })),
    })) events.push(event);
  }
  expect(saved).toEqual({ profileId: "test", model: neon + "-high", reasoningEffort: "none" });
  const calls = await test.rows();
  expect(calls.filter(row => row.method === "session/load").map(row => row.params.sessionId)).toEqual(["stable"]);
  expect(calls.filter(row => row.method === "session/set_model").map(row => row.params.modelId)).toEqual([
    neon + "-high", neon + "-low",
  ]);
  expect(calls.filter(row => row.method === "session/prompt").map(row => row.params.prompt)).toEqual([
    [{ type: "text", text: "user: one" }], [{ type: "text", text: "two" }],
  ]);
  await expect(service.runtime("test", {
    projectId: "test", sessionId, content: "three", selection: { ...saved, cliReasoning: "max" },
  })).rejects.toThrow(/disabled|unavailable/);
  expect((await test.rows()).length).toBe(calls.length);
});

it("keeps a live family and its saved source distinct when the ACP menu also offers other levels", async () => {
  const original = Object.freeze({ profileId: "test", model: neon + "-high", reasoningEffort: "none" as const });
  const test = await fixture([], {
    // A live provider can expose only the normalized config options.
    configOptions: [
      { ...config[0], currentValue: neon, options: [{ value: neon, name: "Gemini 4 Neon" }] },
      { ...config[1], currentValue: "medium" },
    ],
  });
  const store = new ConnectionStore(root);
  const service = new ConnectionService(store, async () => {}, [test.adapter]);
  await store.syncLaunchConnection(undefined, { ...test.connection, launchManaged: true }, await test.inspect(), 0);
  const checkLive = async () => {
    const [profile] = await service.profiles();
    expect(profile?.models).toEqual([neon]);
    const selected = resolveCliModelVariant(profile, original);
    expect(selected).toEqual({ ...original, model: neon, cliReasoning: "high" });
    expect(pickerModelIds(profile!, selected)).toEqual([neon]);
    return selected;
  };
  const selected = await checkLive();
  const info = await service.modelOptions("test", original.model);
  expect(info.id).toBe(neon);
  expect(info.reasoningOptions?.map(level => level.id)).toEqual(levels);
  await test.run(selected.model, selected.cliReasoning);
  await checkLive();
  expect((await test.rows()).filter(row => row.method === "session/set_config_option").map(row => row.params.value))
    .toEqual(["high"]);
  expect(original).toEqual({ profileId: "test", model: neon + "-high", reasoningEffort: "none" });
});

it("leaves oversized executor warnings unparsed and keeps diagnostics bounded", () => {
  const line = "⚠ agent executor error: " + "Error 400, Message: , Status: A, ".repeat(2000) + "Status: B";
  expect(executorFailure(line)).toBeUndefined();
  expect(antigravityNotice(line)).toEqual({
    operation: "cli.antigravity.executor", level: "error", code: "MODEL_CONNECTION_UNAVAILABLE",
  });
});

it.each(["Error 400, Message: , Status: A, ", ", Status: A", "Error 400, Message: "])(
  "parses near-limit repeated fragments within the upstream time bound (%s)", part => {
    const lead = "⚠ agent executor error: ";
    const input = lead + part.repeat(Math.floor((16000 - lead.length) / part.length)) + "x";
    expect(input.length).toBeLessThanOrEqual(16384);
    const start = performance.now();
    const result = executorFailure(input);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(100);
    expect(result).toBeUndefined();
  },
);

it.each([
  ["⚠ agent executor error: failed to create Gemini client: failed to find default credentials", "auth"],
  ["API key not valid. Please pass a valid API key.", "auth.key"],
])("leaves unstructured warnings to the outer notice handler (%s)", (line, kind) => {
  expect(executorFailure(line)).toBeUndefined();
  expect(antigravityNotice(line)).toEqual({
    level:"error", operation:"cli.antigravity." + kind, code:"MODEL_CONNECTION_AUTH",
  });
});

it.each([
  ["Please use API Key or other form of API consumer identity", "[]", "auth"],
  ["Please use API Key", "[reason:API_KEY_EXPIRED]", "auth.key"],
  ["API_KEY_INVALID", "[reason:OTHER]", "auth"],
])("names the rejected key only for a provider reason (%s, %s)", (message, details, kind) => {
  const line = "⚠ agent executor error: generating and executing: Error 403, Message: " +
    message + ", Status: PERMISSION_DENIED, Details: " + details;
  expect(executorFailure(line)).toEqual({
    level:"error", operation:"cli.antigravity." + kind, code:"MODEL_CONNECTION_AUTH", status:403,
  });
});

it("waits for a final quota receipt, then keeps the same words in a successful reply", async () => {
  const end = join(root, "complete");
  const test = await fixture([chunk("⚠ agent executor error: " + exhausted)], live, undefined,
    { end, onLoad: [chunk(exhausted)] });
  const outcome = test.run().then(() => "unexpected success", (error: Error) => error.message);
  try {
    await vi.waitFor(() => expect(test.diagnostic).toHaveBeenCalledOnce(), { timeout: 3500 });
    expect(test.saved.map(row => !!row.pending)).toEqual([true]);
    expect(test.events).toEqual([]);
  } finally {
    await writeFile(end, "finish");
  }
  expect(await outcome).toContain("MODEL_CONNECTION_RATE_LIMIT");
  expect(test.saved.map(row => !!row.pending)).toEqual([true,false]);
  await test.run();
  expect(test.events).toEqual([{ type: "text-delta", text: exhausted }, { type: "completed" }]);
  expect(test.diagnostic).toHaveBeenCalledOnce();
  expect((await test.rows()).filter(row => row.method === "session/prompt")).toHaveLength(2);
});

it.each(["gemini-9-ultra-high", "gpt-oss-120b-medium"])(
  "sends an enabled ungrouped model without rewriting its suffix (%s)", async model => {
    const test = await fixture([], { models:{
      currentModelId: "flash",
      availableModels: [{modelId: "flash",name: "Flash"}, {modelId:model, name:"Unpaired"}, ...variants],
    } });
    const store = new ConnectionStore(root);
    const service = new ConnectionService(store, async () => {}, [test.adapter]);
    await store.syncLaunchConnection(undefined, { ...test.connection, launchManaged:true }, await test.inspect(), 0);
    const [profile] = await service.profiles();
    const saved = {profileId:"test", model, reasoningEffort:"none" as const};
    const selection = resolveCliModelVariant(profile, saved);
    expect(pickerModelIds(profile!, selection)).toContain(model);
    expect(selection).toEqual(saved);
    const sessionId = "solo" as ModelRequest["sessionId"];
    const runtime = await service.runtime("test", { projectId:"test", sessionId, content:"hello", workspacePath:root, selection });
    const events: AgentEvent[] = [];
    for await (const event of runtime.run({
      sessionId,runId:"solo" as ModelRequest["runId"],tools:[],workspacePath:root,signal:AbortSignal.timeout(5000),
      messages:[{ id:"one",role:"user",content:"hello",createdAt:"" }],
    })) events.push(event);
    expect(events).toEqual([{type:"completed"}]);
    const rows = await test.rows();
    expect(rows.filter(r=>r.method==="session/set_model").map(r=>r.params.modelId)).toEqual([model]);
    expect(rows.filter(r=>r.method==="session/prompt")).toHaveLength(1);
  },
);
