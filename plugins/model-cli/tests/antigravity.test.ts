import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentConnection, AgentEvent, ModelRequest } from "@yomni/contracts";
import type { RuntimePorts, ThreadBinding } from "../src/adapter";
import { createAdapters } from "../src/adapters/registry";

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
async function fixture(messages: object[] = [], state: object = live) {
  const executable = join(root, "agy.cjs");
  const path = join(root, "trace");
  await writeFile(executable, `
    const trace = data => require("node:fs").appendFileSync(${JSON.stringify(path)}, JSON.stringify(data)+"\\n");
    trace({args:process.argv.slice(2), env:process.env.AGY_CLI_DISABLE_AUTO_UPDATE});
    const send = data => console.log(JSON.stringify({jsonrpc:"2.0",...data}));
    const state = ${JSON.stringify(state)};
    const frames = ${JSON.stringify(messages)};
    let prompt;
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const row=JSON.parse(line);
      trace(row);
      const {id,method}=row;
      if(method==="initialize") return send({id,result:{protocolVersion:1,agentCapabilities:{
        loadSession:true, promptCapabilities:{image:true}
      }}});
      if(method==="session/new" || method==="session/load") return send({id,result:{sessionId:"stable",...state}});
      if(method==="session/prompt") {
        prompt=id;
        frames.forEach(send);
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
  return { run, saved, events, approve, diagnostic, inspect:()=>adapter.inspect(connection),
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
