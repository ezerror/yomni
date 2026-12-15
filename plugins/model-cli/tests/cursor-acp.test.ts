import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentConnection, AgentEvent, ModelRequest } from "@yomni/contracts";
import type { RuntimePorts, ThreadBinding } from "../src/adapter";
import { createAdapters } from "../src/adapters/registry";
import { ConnectionStore } from "../src/connection-store";
import { ConnectionService } from "../src/connection-service";

let root:string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(),"cursor cli "));
  vi.stubEnv("CURSOR_CONFIG_DIR",join(root,"profile"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root,{recursive:true,force:true,maxRetries:4});
});

const toggle = (id:string) => ({id,type:"select",currentValue:"false",
  options:["false","true"].map(value=>({value,name:value}))});
const effort = {id:"effort",category:"thought_level",type:"select",currentValue:"low",
  options:["low","extra-high","high"].map(value=>({value,name:value}))};
const models = [{value:"default",name:"Auto"},{value:"gpt-5",name:"GPT",configOptions:[effort,toggle("fast")]},
  {value:"gpt-5-fast",name:"Fast"},{value:"claude-opus-4-6",name:"Opus"}];
const opts = [{id:"model",type:"select",currentValue:"default",options:models},effort,toggle("thinking"),toggle("fast")];
const options = [{id:"one",label:"One"},{id:"two",label:"Two"}];
const question = {id:"color",prompt:"Choose",allowMultiple:true,options};
const fallback = {method:"session/request_permission",params:{
  toolCall:{toolCallId:"q",title:"Group",content:[{type:"content",content:{type:"text",text:"Choose now"}}]},
  options:[{optionId:"one",name:"One",kind:"allow_once"},{optionId:"__ask_question_skip__",name:"Skip",kind:"allow_once"}],
}};

async function fixture(frame?:object, listed:object[] = models) {
  const executable = join(root,"cursor.cjs");
  const trace = join(root,"log");
  await writeFile(executable,`
    const log=row=>require("node:fs").appendFileSync(${JSON.stringify(trace)},JSON.stringify(row)+"\\n");
    log({args:process.argv.slice(2),profile:process.env.CURSOR_CONFIG_DIR});
    const send=row=>console.log(JSON.stringify({jsonrpc:"2.0",...row}));
    const configOptions=${JSON.stringify(opts)};
    const frame=${JSON.stringify(frame ?? null)};
    let prompt;
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const row=JSON.parse(line); log(row);
      const {id,method,params}=row;
      if(method==="initialize") return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}}}});
      if(method==="cursor/list_available_models") return send({id,result:{models:${JSON.stringify(listed)}}});
      if(method==="session/new" || method==="session/load") return send({id,result:{sessionId:"stable",configOptions}});
      if(method==="session/set_config_option"){
        configOptions.find(o=>o.id===params.configId).currentValue=params.value;
        return send({id,result:{configOptions}});
      }
      if(method==="session/prompt"){
        prompt=id;
        if(frame) return send({id:0,...frame});
      }
      if(!method || method==="session/prompt") return send({id:prompt,result:{stopReason:"end_turn"}});
      send({id,error:{code:-32601,message:"unexpected"}});
    });
  `);
  const connect = () => {
    const adapter = createAdapters(root,async()=>{}).find(v=>v.descriptor.id==="cursor");
    if (!adapter) throw new Error("Cursor ACP adapter missing");
    return adapter;
  };
  const connection:AgentConnection = {id:"test",name:"Cursor",adapterId:"cursor",authentication:"cli",
    enabled:true,models:["default"],executable,updatedAt:""};
  const sessionId = "chat" as ModelRequest["sessionId"];
  let binding:ThreadBinding|undefined;
  const approve=vi.fn(async()=>true);
  const events:AgentEvent[]=[];
  const run = async (model="auto",ask?:RuntimePorts["ask"],cliReasoning?:string) => {
    const runtime = connect().runtime(connection,{projectId:"p",sessionId,content:"one",
      selection:{model,profileId:"test",reasoningEffort:"none",...(cliReasoning && {cliReasoning})}},
    {load:async()=>binding,save:async(_,value)=>{binding=value;},approve,...(ask && {ask})});
    for await (const event of runtime.run({sessionId,runId:"r" as ModelRequest["runId"],workspacePath:root,
      workspaceGuard:"allow",signal:AbortSignal.timeout(5000),tools:[],
      messages:(binding?["one","two"]:["one"]).map(id=>({id,role:"user",content:id,createdAt:""})),
    })) events.push(event);
  };
  const rows=async()=> (await readFile(trace,"utf8")).trim().split("\n").map(s=>JSON.parse(s));
  return {run,rows,approve,events,connection,inspect:()=>connect().inspect(connection)};
}

it("loads an adopted project through a fresh service and sends only unseen messages",async()=>{
  const {connection,rows} = await fixture();
  const store = new ConnectionStore(root);
  const {id} = await store.save({adapterId:"cursor",authentication:"cli",enabled:true,executable:connection.executable,
    models:["default"],name:"Cursor"});
  const sessionId = "chat" as ModelRequest["sessionId"];
  await store.saveConversationBinding(id,sessionId,"p",{threadId:"stable",lastMessageId:"old",requireSameThread:true});
  const send = async (inputs:string[])=>{
    const service = new ConnectionService(new ConnectionStore(root),async()=>{});
    const runtime = await service.runtime(id,{sessionId,projectId:"p",content:inputs.at(-1)!,workspacePath:root,
      selection:{profileId:id,model:"default",reasoningEffort:"none"}});
    const output:AgentEvent[]=[];
    for await (const event of runtime.run({sessionId,workspacePath:root,runId:"run" as ModelRequest["runId"],
      messages:inputs.map(key=>({id:key,content:key,role:"user",createdAt:""})),tools:[],signal:AbortSignal.timeout(5000)}))
      output.push(event);
  };
  await send(["old","next"]);
  await send(["old","next","final"]);
  await expect(send(["old","next","final"])).rejects.toThrow(/already been delivered/);
  const trace = await rows();
  expect(trace.some(r=>r.method==="session/new")).toBe(false);
  expect(trace.filter(r=>r.method==="session/load").map(r=>r.params.sessionId)).toEqual(["stable","stable"]);
  expect(trace.filter(r=>r.method==="session/prompt").map(r=>r.params.prompt[0].text)).toEqual(["next","final"]);
  expect(await store.loadConversationBinding(id,sessionId,"p")).toMatchObject({
    lastMessageId:"final",requireSameThread:true,nativeRoot:join(root,"profile")});
  vi.stubEnv("CURSOR_CONFIG_DIR",join(root,"other-account"));
  await expect(send(["old","next","final","different"])).rejects.toThrow(/original CLI configuration/);
  expect((await rows()).filter(r=>r.method==="session/load")).toHaveLength(2);
});

it("discovers Cursor models without creating a chat or authenticating",async()=>{
  const f=await fixture();
  expect((await f.inspect()).models[1]).toMatchObject({id:"gpt-5",images:true,
    reasoningOptions:[{id:"low",isDefault:true},{id:"extra-high"},{id:"high"}]});
  const rows=await f.rows();
  expect(rows[0]).toEqual({args:["--disable-auto-update","acp"],profile:join(root,"profile")});
  expect(rows[1].params.clientCapabilities._meta.parameterizedModelPicker).toBe(true);
  expect(rows.slice(1).map(r=>r.method)).toEqual(["initialize","cursor/list_available_models"]);
});

it("does not invent a catalog or start a probe session on malformed replies",async()=>{
  const f=await fixture(undefined,[]);
  await expect(f.inspect()).rejects.toThrow(/models/);
  expect((await f.rows()).some(r=>r.method==="session/new")).toBe(false);
});

it.each([
  ["auto",{}],["cursor-gpt-5-xhigh-fast",{model:"gpt-5",effort:"extra-high",fast:"true"}],
  ["gpt-5-fast",{model:"gpt-5-fast"}],["claude-4.6-opus-high-thinking",{model:"claude-opus-4-6",thinking:"true",effort:"high"}],
] as const)("opens and reloads %s through ACP with its own options",async (model,wanted)=>{
  const f=await fixture();
  await f.run(model);
  await f.run(model);
  const rows=await f.rows();
  expect(rows.filter(r=>r.method==="session/new")).toHaveLength(1);
  expect(rows.find(r=>r.method==="session/load").params.sessionId).toBe("stable");
  expect(rows.filter(r=>r.method==="session/prompt")).toHaveLength(2);
  expect(rows.filter(r=>r.method==="initialize").every(r=>r.params.clientCapabilities._meta.parameterizedModelPicker)).toBe(true);
  const writes=rows.filter(r=>r.method==="session/set_config_option");
  expect(Object.fromEntries(writes.map(r=>[r.params.configId,r.params.value]))).toEqual(wanted);
  expect(writes).toHaveLength(Object.keys(wanted).length*2);
});

it("queries grouped questions before any permission shortcut",async()=>{
  const f=await fixture({method:"cursor/ask_question",params:{questions:[question,{...question,id:"next",allowMultiple:false}]}});
  await f.run("auto",async()=>({kind:"answers",answers:[
    {questionId:"color",optionIds:["two","one"]},{questionId:"next",optionIds:["two"]}]}));
  expect((await f.rows()).find(r=>r.id===0 && r.result).result).toEqual({outcome:{outcome:"answered",answers:[
    {questionId:"color",selectedOptionIds:["two","one"]},{questionId:"next",selectedOptionIds:["two"]}]}});
  expect(f.approve).not.toHaveBeenCalled();
});

it("skips oversized groups without dropping the extra questions or asking for approval",async()=>{
  const f=await fixture({method:"cursor/ask_question",params:{
    questions:Array.from({length:5},(_,i)=>({...question,id:String(i)}))}});
  const ask=vi.fn(async()=>null);
  await f.run("auto",ask);
  expect(ask).not.toHaveBeenCalled();
  expect((await f.rows()).find(r=>r.id===0 && r.result).result.outcome.outcome).toBe("skipped");
});

it("cancels a fabricated selection and does not turn it into a permission",async()=>{
  const f=await fixture({method:"cursor/ask_question",params:{questions:[question]}});
  await f.run("auto",async()=>({kind:"answers",answers:[{questionId:"color",optionIds:["other"]}]}));
  expect((await f.rows()).find(r=>r.id===0 && r.result).result.outcome.outcome).toBe("cancelled");
  expect(f.approve).not.toHaveBeenCalled();
});

it("rejects unknown models before sending the prompt",async()=>{
  const f=await fixture();
  await expect(f.run("missing")).rejects.toThrow(/Refresh Cursor/);
  expect((await f.rows()).some(r=>r.method==="session/prompt")).toBe(false);
});

it.each([false,true])("never auto-answers the fallback permission (user present = %s)",async present=>{
  const f=await fixture(fallback);
  await f.run("auto",present?async(_,questions)=>{
    expect(questions[0]?.question).toBe("Choose now");
    return {kind:"answers",answers:[{questionId:questions[0]!.id,optionIds:["__ask_question_skip__"]}]};
  }:undefined);
  expect((await f.rows()).find(r=>r.id===0 && r.result).result.outcome).toEqual(present?
    {outcome:"selected",optionId:"__ask_question_skip__"}:{outcome:"cancelled"});
});

it.each(["cursor/update_todos","cursor/task","cursor/generate_image","cursor/create_plan"])("settles %s once",async method=>{
  const f=await fixture({method,params:{plan:"Plan outline"}});
  await f.run();
  const plan=method==="cursor/create_plan";
  expect((await f.rows()).filter(r=>r.id===0 && r.result).map(r=>r.result)).toEqual([plan?{outcome:{outcome:"accepted"}}:{}]);
  if(plan) expect(f.events).toContainEqual({type:"text-delta",text:"Plan outline"});
});
