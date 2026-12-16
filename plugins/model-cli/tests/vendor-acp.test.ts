import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentConnection, AgentEvent, ApprovalMode, ModelRequest } from "@yomni/contracts";
import type { RuntimePorts, ThreadBinding } from "../src/adapter";
import { createAdapters } from "../src/adapters/registry";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";
import { sessionResume } from "../src/session-history-resume";
import { ConnectionStore } from "../src/connection-store";
import { ModelCliOwner } from "../src/owner";
import type { PluginContext } from "@yomni/contracts/plugin";

let root:string;
beforeEach(async()=>{
  root=await mkdtemp(join(tmpdir(),"vendor acp "));
  for (const key of ["COPILOT_HOME","FACTORY_HOME_OVERRIDE","QWEN_HOME","HERMES_HOME","CLINE_DIR"])
    vi.stubEnv(key,join(root,key));
  vi.stubEnv("COPILOT_ALLOW_ALL","true");
});
afterEach(async()=>{
  vi.unstubAllEnvs();
  await rm(root,{recursive:true,force:true,maxRetries:4});
});

const agents = [
  ["cline","cline",["--acp"]],
  ["hermes","hermes",["acp"]],
  ["copilot","copilot",["--acp"]],
  ["qwen-code","qwen",["--acp"]],
  ["droid","droid",["exec","--output-format","acp"]],
] as const;
type Vendor = typeof agents[number][0];
const modes = {
  cline:[],
  hermes:["ask","workspace_session","session"],
  "qwen-code":["default","auto","yolo"],
  droid:["normal","auto-medium","auto-high"],
  copilot:[],
};
const modeNames = ["ask","smart","full"] as const;

it.each(["droid","copilot","hermes","cline"] as const)("uses the original %s home for both history destinations",async agent=>{
  const droid=agent==="droid";
  const key={droid:"FACTORY_HOME_OVERRIDE",copilot:"COPILOT_HOME",cline:"CLINE_DIR",hermes:"HERMES_HOME"}[agent];
  const account=agent==="hermes"?join(root,key,"profiles","work"):join(root,key);
  if(agent==="hermes") {
    await mkdir(account,{recursive:true});
    await writeFile(join(root,key,"active_profile"),"work");
    const db=new DatabaseSync(join(account,"state.db"));
    try {
      db.exec("CREATE TABLE sessions(id TEXT,started_at INT,cwd TEXT); CREATE TABLE messages(id INT,session_id TEXT,role TEXT,content TEXT,timestamp INT);");
      db.prepare("INSERT INTO sessions VALUES('original',1234567890,?)").run(root);
      db.exec("INSERT INTO messages VALUES(1,'original','user','first',1)");
    } finally {db.close();}
  } else if(agent==="cline") {
    const dir=join(account,"data","sessions","original");
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,"original.json"),JSON.stringify({session_id:"original",workspace_root:root,prompt:"first"}));
  } else {
  const dir=droid?join(account,".factory","sessions"):join(account,"session-state");
  await mkdir(dir,{recursive:true});
  const rows=droid?[{type:"session_start",id:"original",cwd:root},{type:"message",role:"user",text:"first"}]:
    [{type:"session.start",data:{sessionId:"original",context:{cwd:root}}},{type:"user.message",data:{content:"first"}}];
  await writeFile(join(dir,"original.jsonl"),rows.map(row=>JSON.stringify(row)).join("\n"));
  }
  const store=new ConnectionStore(root);
  const profile=await store.save({name:agent,adapterId:agent,executable:agent,authentication:"cli",enabled:true,models:["m"]});
  const signal=new AbortController().signal;
  const owner=new ModelCliOwner({storagePath:root,signal,pluginId:"yomni.model-cli",services:{
    recordsQuery:{call:async(method:string)=>method==="list"?[]:undefined},recordsWrite:{call:async()=>{}},
  }} as unknown as PluginContext);
  const result=await scanSessionHistory(signal,root,process.env,new Set([agent]));
  expect(result.records).toHaveLength(1);
  const history=new SessionHistory(async()=>result);
  try {
    const context={signal,workspacePath:root,projectId:"p",workspaces:[{path:root,projectId:"p",projectName:"test"}],
      chatSources:(await owner.historyChatSources(signal))!};
    const page=await history.query({agents:[agent]},context);
    expect(page.entries[0]!.actions).toEqual(expect.arrayContaining(["resume","resume-chat"]));
    expect(sessionResume(result.records[0]!)?.env).toEqual({[key]:account});
    const chat=await owner.openHistoryChat(result.records[0]!,true,context);
    expect(await store.loadConversationBinding(profile.id,chat,"p")).toMatchObject({
      nativeRoot:account,threadId:"original",requireSameThread:true,
    });
    vi.stubEnv(key,join(root,"other"));
    expect(history.page({agents:[agent]},{...context,chatSources:(await owner.historyChatSources(signal))!})
      .entries[0]!.actions).not.toContain("resume-chat");
  } finally {history.close();}
});

async function fixture(agent:Vendor, frames:object[]=[], behavior="normal") {
  const adapter=createAdapters(root,async()=>{}).find(a=>a.descriptor.id===agent);
  if (!adapter) throw new Error("Missing "+agent+" adapter");
  const executable=join(root,"cli.cjs");
  const trace=join(root,"trace");
  await writeFile(executable,`
    const log=r=>require("node:fs").appendFileSync(${JSON.stringify(trace)},JSON.stringify(r)+"\\n");
    log({args:process.argv.slice(2),allow:process.env.COPILOT_ALLOW_ALL,
      cline:process.env.CLINE_DIR,backend:process.env.CLINE_SESSION_BACKEND_MODE,hermes:process.env.HERMES_HOME,
      update:process.env.DROID_DISABLE_AUTO_UPDATE,auto:process.env.FACTORY_DROID_AUTO_UPDATE_ENABLED});
    const send=r=>console.log(JSON.stringify({jsonrpc:"2.0",...r}));
    const frames=${JSON.stringify(frames)};
    const modeValues=${JSON.stringify(modes[agent])};
    const behavior=${JSON.stringify(behavior)};
    const fs=require("node:fs");
    const native=behavior==="edited" && fs.existsSync(__filename+".next") ? "native-2" :
      behavior==="orphan" ? "worker" : "native";
    const configOptions=[{type:"select",id:"model",category:"model",currentValue:"m",options:[{value:"m",name:"m"}]}];
    if(modeValues.length && behavior!=="absent") configOptions.push({type:"select",id:"policy",category:"mode",currentValue:behavior==="stale"?modeValues[0]:"unknown",
      options:modeValues.map(value=>({value,name:value}))});
    let prompt;
    require("node:readline").createInterface({input:process.stdin}).on("line",s=>{
      const row=JSON.parse(s),{id,method,params}=row;log(row);
      if(method==="initialize") return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}}}});
      if(method==="session/new" || method==="session/load") {
        if (behavior==="edited") fs.writeFileSync(__filename+".next","opened");
        return send({id,result:{sessionId:native,configOptions}});
      }
      if(method==="session/set_config_option"){
        if(behavior==="stale") return send({id,result:{}});
        if(behavior==="old-mode"){
          configOptions.find(o=>o.id===params.configId).currentValue=params.value;
          send({method:"session/update",params:{sessionId:native,_meta:{isReplay:true},
            update:{sessionUpdate:"config_option_update",configOptions}}});
          return send({id,result:{}});
        }
        if(behavior!=="ignored") configOptions.find(o=>o.id===params.configId).currentValue=params.value;
        if(behavior==="notify"){
          send({method:"session/update",params:{sessionId:"native",update:{sessionUpdate:"config_option_update",configOptions}}});
          return send({id,result:{}});
        }
        return send({id,result:{sessionId:behavior==="foreign"?"another":native,configOptions}});
      }
      if(method==="session/prompt"){
        prompt=id;
        if (behavior==="siblings") {
          frames.slice(0,2).forEach(send);
          send({id:prompt,result:{stopReason:"end_turn"}});
          return frames.slice(2).forEach((frame,i)=>setTimeout(()=>send(frame),30*(1+i)));
        }
        if (behavior==="late" || behavior==="lost" || behavior==="stop") {
          frames.slice(0,-1).forEach(send);
          send({id:prompt,result:{stopReason:"end_turn"}});
          if (behavior==="late") return setTimeout(()=>send(frames.at(-1)),60);
          if (behavior==="lost") return setTimeout(()=>process.exit(0),60);
          return;
        }
        frames.forEach(send);
        if(frames.some(item=>item.id!==undefined))return;
      }
      if(!method || method==="session/prompt")return send({id:prompt,result:{stopReason:"end_turn"}});
      send({id,error:{code:-32601,message:"unsupported"}});
    });
  `);
  const connection:AgentConnection={id:"local",adapterId:agent,enabled:true,name:agent,executable,
    authentication:"cli",models:["m"],updatedAt:""};
  const sessionId="chat" as ModelRequest["sessionId"];
  const approve=vi.fn(async()=>false);
  const saved:ThreadBinding[]=[];
  const events:AgentEvent[]=[];
  const run=async(mode:ApprovalMode="ask",guard?:"ask"|"allow",ask?:RuntimePorts["ask"],signal=AbortSignal.timeout(5000))=>{
    const runtime=adapter.runtime(connection,{sessionId,projectId:"p",workspacePath:root,content:"new",
      selection:{profileId:"local",reasoningEffort:"none",model:"m"}},
      {load:async()=>saved.at(-1),save:async(_,b)=>{saved.push(b);},approvalMode:()=>mode,approve,...(ask&&{ask}),
        image:async()=>({path:join(root,"test.png"),mimeType:"image/png",data:"Zg=="})});
    for await (const event of runtime.run({sessionId,runId:"r" as ModelRequest["runId"],workspacePath:root,tools:[],
      signal,...(guard&&{workspaceGuard:guard}),
      messages:(saved.length ? behavior==="edited" ? ["edit"] : ["one","two"] : ["one"]).map(id=>({id,content:id,role:"user",createdAt:"",
        ...(id==="edit" && { previousLinkIds:["one"] }),
        ...(behavior==="image"&&{attachments:[{id:"image",name:"test.png",mimeType:"image/png",size:1}]})}))}))
      events.push(event);
  };
  return {adapter,connection,run,saved,approve,events,rows:async()=>(await readFile(trace,"utf8")).trim().split("\n").map(r=>JSON.parse(r))};
}

function task(update:object,sessionId="native",toolCallId="child") {
  return {method:"session/update",params:{sessionId,update:{sessionUpdate:"tool_call_update",toolCallId,name:"Task",...update}}};
}
const launch = [
  task({sessionUpdate:"tool_call",status:"pending",rawInput:{description:"Index files",prompt:"private context"}}),
  task({_meta:{subagent_session_info:{session_id:"linked"}}}),
  task({status:"in_progress",rawOutput:{text:"Running in background"}}),
  task({status:"completed",content:[]}),
];
const done = task({status:"completed",rawOutput:{text:"PONG"}});

it.each([
  ["completed","PONG","completed"],
  ["failed","Tool execution cancelled by user","failed"],
  ["failed","Tool execution was interrupted","failed"],
  ["failed","Bad input","failed"],
] as const)("retains Droid Task until the late result %s %s",async(status,text,expected)=>{
  const f=await fixture("droid",[...launch,
    task({status:"completed",rawOutput:{text:"foreign"}},"other"),
    task({status:"completed",rawOutput:{text:"history"},_meta:{isReplay:true}}),
    task({status,rawOutput:{text}})],"late");
  await f.run();
  const tools=f.events.filter(e=>e.type==="external-tool");
  expect(tools.at(-1)).toMatchObject({name:"Task",id:"child",status:expected,output:text});
  expect(tools.slice(0,-1).every(t=>t.status==="running")).toBe(true);
  expect(tools.some(t=>t.name==="Task" && (t.input as {description?:string} | undefined)?.description==="Index files")).toBe(true);
  expect(JSON.stringify(tools)).not.toMatch(/private context|foreign|history/);
  expect(f.events.at(-1)).toEqual({type:"completed"});
  expect(f.saved.map(r=>!!r.pending)).toEqual([true,false]);
});

it.each(["lost","stop"])("keeps the confirmed parent receipt if its Droid child is interrupted (%s)",async behavior=>{
  const f=await fixture("droid",[...launch,done],behavior);
  const controller=new AbortController();
  const running=f.run("ask",undefined,undefined,controller.signal);
  const rejection=expect(running).rejects.toThrow();
  if (behavior==="stop") {
    await vi.waitFor(()=>expect(f.saved).toHaveLength(2));
    controller.abort();
  }
  await rejection;
  expect(f.saved.map(r=>!!r.pending)).toEqual([true,false]);
  expect(f.events.some(event=>event.type==="completed")).toBe(false);
  expect((await f.rows()).filter(r=>r.method==="session/prompt")).toHaveLength(1);
});

it("waits for both children, ignoring replay, unrelated calls and late permission requests",async()=>{
  const f=await fixture("droid",[
    task({status:"in_progress",rawInput:{subagent_type:"scanner"}}),
    task({status:"in_progress"},"native","sibling"),
    task({status:"completed",rawOutput:{text:"unrelated"}},"native","unknown"),
    {id:"late",method:"session/request_permission",params:{sessionId:"native",options:[]}},
    {method:"yomni/completed",params:{stopReason:"end_turn"}},
    task({status:"completed",rawOutput:{text:"second"}},"native","sibling"),
    task({status:"completed",rawOutput:{text:"duplicate"}},"native","sibling"),
    done,
  ],"siblings");
  await f.run();
  expect(f.approve).not.toHaveBeenCalled();
  expect((await f.rows()).find(r=>r.id==="late")?.error).toBeDefined();
  const tools=f.events.filter(e=>e.type==="external-tool");
  expect(tools.map(t=>[t.id,t.status])).toEqual([
    ["child","running"],["sibling","running"],["sibling","completed"],["child","completed"],
  ]);
  expect(tools.at(-1)).toMatchObject({input:{description:"scanner"},output:"PONG"});
  expect(f.saved).toHaveLength(2);
});

it("finishes without waiting for a denied Task or one still awaiting permission",async()=>{
  const f=await fixture("droid",[launch[0]!,task({status:"failed",rawOutput:{text:"denied"}}),
    task({status:"pending"},"native","another")]);
  await f.run();
  expect(f.events).toContainEqual(expect.objectContaining({id:"child",status:"failed",output:"denied"}));
  expect(f.events.at(-1)).toEqual({type:"completed"});
});

it.each(agents)("loads %s after restart and never creates model probe sessions",async (agent,exe,args)=>{
  const f=await fixture(agent);
  expect(f.adapter.descriptor).toMatchObject({executable:exe,args,capabilities:{modelDiscovery:false,manualModels:true}});
  expect((await f.adapter.inspect(f.connection)).models.map(m=>m.id)).toEqual(["m"]);
  expect((await f.rows()).filter(r=>r.method).map(r=>r.method)).toEqual(["initialize"]);
  await f.run();
  await f.run();
  const rows=await f.rows();
  expect(rows.filter(row=>row.args).map(row=>row.args)).toEqual([args,args,args]);
  expect(rows.filter(row=>row.method==="session/new")).toHaveLength(1);
  expect(rows.filter(row=>row.method==="session/load").map(row=>row.params.sessionId)).toEqual(["native"]);
  expect(rows.filter(row=>row.method==="session/prompt")).toHaveLength(2);
  if(agent==="copilot") expect(rows[0].allow).toBeUndefined();
  if(agent==="cline") {
    expect(rows[0]).toMatchObject({cline:join(root,"CLINE_DIR"),backend:"local"});
    expect((await f.adapter.inspect(f.connection)).models[0]?.images).toBe(false);
  }
  if(agent==="hermes") expect(rows[0].hermes).toBe(join(root,"HERMES_HOME"));
  if(agent==="droid") expect(rows[0]).toMatchObject({update:"true",auto:"false"});
  expect(f.saved.at(-1)?.pending).toBeFalsy();
});

for (const agent of ["droid","qwen-code","hermes"] as const) {
  it(agent+" checks the workspace override again after reloading",async()=>{
    const f=await fixture(agent);
    await f.run("full","ask");
    await f.run("ask","allow");
    expect((await f.rows()).filter(row=>row.method==="session/set_config_option").map(row=>row.params.value))
      .toEqual([modes[agent][0],modes[agent][2]]);
  });
  it.each(modeNames)(agent+" verifies the selected %s mode before prompting",async mode=>{
    const f=await fixture(agent,[],"notify");
    await f.run(mode);
    const rows=await f.rows();
    const change=rows.findIndex(row=>row.method==="session/set_config_option");
    expect(change).toBeGreaterThan(0);
    expect(rows[change].params).toEqual({sessionId:"native",configId:"policy",value:modes[agent][modeNames.indexOf(mode)]});
    expect(rows.findIndex(row=>row.method==="session/prompt")).toBeGreaterThan(change);
  });
  it.each(["foreign","ignored","absent","stale","old-mode"])(agent+" never sends a prompt after an unconfirmed mode (%s)",async fault=>{
    const f=await fixture(agent,[],fault);
    await expect(f.run("full","ask")).rejects.toThrow();
    expect(f.saved).toEqual([]);
    expect((await f.rows()).some(row=>row.method==="session/prompt")).toBe(false);
  });
}

it.each(["clarify-1","model-confirm-2"])("keeps Hermes %s under human control even with full access",async toolCallId=>{
  const f=await fixture("hermes",[{id:0,method:"session/request_permission",params:{sessionId:"native",
    toolCall:{toolCallId,title:"Proceed?"},
    options:[{kind:"allow_once",name:"Yes",optionId:"yes"},{kind:"reject_once",name:"No",optionId:"no"}]}}]);
  await f.run("full","allow");
  await f.run("full","allow",async()=>({kind:"answers",answers:[{questionId:"q1",optionIds:["o2"]}]}));
  expect((await f.rows()).filter(row=>row.id===0&&row.result).map(row=>row.result.outcome))
    .toEqual([{outcome:"cancelled"},{outcome:"selected",optionId:"no"}]);
  expect(f.approve).not.toHaveBeenCalled();
});
it("detects a refused Hermes prompt without including the reply in the error",async()=>{
  const f=await fixture("hermes",[task({sessionUpdate:"agent_message_chunk",
    content:{type:"text",text:"⚠️ Hermes is not connected to any AI provider yet. private details"}})]);
  await expect(f.run()).rejects.toThrow("MODEL_CONNECTION_AUTH");
  expect(JSON.stringify(f.events)).not.toContain("private details");
});
it("does not break other CLI connections or history when the Hermes profile cannot be read",async()=>{
  await mkdir(join(root,"HERMES_HOME","active_profile"),{recursive:true});
  const f=await fixture("cline");
  await f.run();
  const signal=new AbortController().signal;
  const store=new ConnectionStore(root);
  for(const agent of ["hermes","cline"])await store.save({name:agent,adapterId:agent,executable:agent,authentication:"cli",enabled:true,models:["m"]});
  const owner=new ModelCliOwner({storagePath:root,signal,pluginId:"yomni.model-cli",services:{
    recordsQuery:{call:async()=>[]},recordsWrite:{call:async()=>{}},
  }} as unknown as PluginContext);
  const sources=await owner.historyChatSources(signal);
  expect(sources?.map(s=>s.agent)).toContain("cline");
  expect(sources?.map(s=>s.agent)).not.toContain("hermes");
  await expect((await fixture("hermes")).run()).rejects.toThrow(/profile/);
});
it("keeps the selected Hermes profile bound and refuses a different active profile on load",async()=>{
  const home=join(root,"HERMES_HOME");
  const first=join(home,"profiles","first");
  await mkdir(first,{recursive:true});
  await writeFile(join(home,"active_profile"),"\uFEFFfirst\r\n");
  const f=await fixture("hermes");
  await f.run();
  expect(f.saved.at(-1)?.nativeRoot).toBe(first);
  expect((await f.rows())[0].hermes).toBe(first);
  await writeFile(join(home,"active_profile"),"default");
  await expect(f.run()).rejects.toThrow(/configuration/);
  expect((await f.rows()).some(r=>r.method==="session/load")).toBe(false);
});
it("does not silently send only the text of a Cline image prompt",async()=>{
  const f=await fixture("cline",[],"image");
  await expect(f.run()).rejects.toThrow(/images/);
  expect((await f.rows()).filter(row=>row.method).map(row=>row.method)).toEqual(["initialize"]);
  expect(f.saved).toEqual([]);
});
it("exposes Cline batch errors and the first nonzero exit code",async()=>{
  const f=await fixture("cline",[task({title:"shell: commands",status:"completed",rawInput:{commands:["a","b"]},
    rawOutput:[{result:"first"},{result:"[Command exited with code -3]\nsecond",success:false}]})]);
  await f.run();
  expect(f.events.find(e=>e.type==="external-tool")).toMatchObject({status:"failed",name:"shell",
    output:"first\nsecond",commandOutcome:{exitCode:-3}});
});
it("reads Hermes command previews and terminal result bullets",async()=>{
  const block=(text:string)=>[{type:"content",content:{type:"text",text}}];
  const f=await fixture("hermes",[
    task({title:"terminal: example",kind:"execute",status:"in_progress",content:block("$ echo hello")}),
    task({title:"terminal: example",status:"completed",content:block("terminal result\n- **output:** hello\n- **exit_code:** 0")}),
  ]);
  await f.run();
  const events=f.events.filter(e=>e.type==="external-tool");
  expect(events[0]).toMatchObject({name:"terminal",input:{command:"echo hello"}});
  expect(events[1]).toMatchObject({output:"hello",commandOutcome:{exitCode:0}});
});
const qwenQuestion={id:0,method:"session/request_permission",params:{sessionId:"native",
  toolCall:{_meta:{qwenInteractionKind:"user_question",qwenQuestions:[
    {question:"Where?",multiSelect:true,options:[{label:"EU"},{label:"US"}]},
    {question:"Why?",options:[]},
  ]}},options:[{kind:"allow_once",optionId:"proceed_once"}]}};

it.each([true,false])("routes Qwen questions before permissions under full access (answered=%s)",async answered=>{
  const f=await fixture("qwen-code",[qwenQuestion]);
  await f.run("full","allow",answered?async(_,questions)=>{
    expect(questions.map(q=>q.id)).toEqual(["0","1"]);
    return {kind:"answers",answers:[{questionId:"0",optionIds:["o2","o1"]},{questionId:"1",optionIds:[],other:"  custom  "}]};
  }:undefined);
  const response=(await f.rows()).find(r=>r.id===0 && r.result);
  expect(response.result).toEqual(answered?{outcome:{outcome:"selected",optionId:"proceed_once"},answers:{0:"US, EU",1:"custom"}}:
    {outcome:{outcome:"cancelled"}});
  expect(f.approve).not.toHaveBeenCalled();
});

it("keeps mid-turn messages in the host queue when Qwen asks to drain it",async()=>{
  const f=await fixture("qwen-code",[{id:0,method:"craft/drainMidTurnQueue",params:{sessionId:"native"}}]);
  await f.run();
  expect((await f.rows()).find(r=>r.id===0 && r.result).result).toEqual({messages:[],hasQueuedPrompt:false});
});

it("refuses malformed Qwen questions even when full access allows the first option",async()=>{
  const f=await fixture("qwen-code",[{...qwenQuestion,params:{...qwenQuestion.params,
    toolCall:{_meta:{qwenInteractionKind:"user_question",qwenQuestions:[]}}}}]);
  await f.run("full","allow");
  expect((await f.rows()).find(r=>r.id===0 && r.error)).toBeDefined();
  expect(f.approve).not.toHaveBeenCalled();
});

it.each([
  ["copilot",{content:"out\n<shellId: 2 completed with exit code 3>",contents:[{type:"shell_exit",exitCode:3}]},"out",3],
  ["droid","Error: Command failed (exit code: -3)\nout\n\n[Process exited with code -3]","out",-3],
  ["qwen-code",{type:"shell_result",output:"out",exitCode:0},"out",0],
  ["qwen-code",{type:"shell_result",output:"partial",exitCode:null,error:"timeout"},"partial\ntimeout",null],
] as const)("normalizes %s output and preserves meaningful exit values",async(agent,rawOutput,output,code)=>{
  const text=typeof rawOutput==="string"?rawOutput:"content" in rawOutput?rawOutput.content:"Command: example\nExit Code: "+code;
  const update={toolCallId:"call",sessionUpdate:"tool_call_update",title:"Run",status:"completed",rawOutput,
    content:[{type:"content",content:{type:"text",text}}]};
  const f=await fixture(agent,[{method:"session/update",params:{sessionId:"native",update}}]);
  await f.run();
  const event=f.events.find(e=>e.type==="external-tool")!;
  expect(event).toMatchObject({output,...(code!==null&&{commandOutcome:{exitCode:code}})});
  if(code===null) expect(event).not.toHaveProperty("commandOutcome");
  if(code) expect(event.status).toBe("failed");
});

it.each([
  ["success", done, "completed", "PONG"],
  ["failure", task({status:"failed",rawOutput:{text:"Bad input"}}), "failed", "Bad input"],
  ["cancel", task({status:"failed",rawOutput:{text:"Tool execution cancelled by user"}}), "failed", "Tool execution cancelled by user"],
  ["denied", task({status:"failed",rawOutput:{text:"Denied"}}), "failed", "Denied"],
] as const)("does not reopen a Droid Task after %s when progress is late", async (kind, result, status, output) => {
  const f = await fixture("droid", [
    ...(kind === "denied" ? [launch[0]!] : launch), result,
    task({status:"in_progress",rawInput:{prompt:"private"}}), done,
  ], "lost");
  await f.run();
  const events = f.events.filter(event => event.type === "external-tool");
  expect(events.at(-1)).toMatchObject({id:"child", status, output});
  expect(f.events.at(-1)?.type).toBe("completed");
  expect(f.saved.map(record => !!record.pending)).toEqual([true,false]);
});

it.each([
  ["duplicate result", task({status:"completed",rawOutput:{text:"wrong"}})],
  ["late failure", task({status:"failed",rawOutput:{text:"wrong"}})],
  ["unnamed update", task({status:"failed",name:undefined,rawInput:{prompt:"private"}})],
  ["late pending", task({status:"pending",rawInput:{description:"wrong"}})],
] as const)("keeps the first Droid receipt before parent completion for %s", async (_, late) => {
  const f = await fixture("droid", [...launch,done,late]);
  await f.run();
  const events = f.events.filter(event => event.type === "external-tool");
  expect(events.at(-1)).toMatchObject({status:"completed",output:"PONG"});
  expect(events.filter(event => event.status !== "running")).toHaveLength(1);
  expect(JSON.stringify(events)).not.toMatch(/wrong|private/);
});

it("keeps a Droid Task active when a statusless tool update arrives before the parent ends", async () => {
  const f = await fixture("droid", [launch[0]!, task({content:[]}), done], "late");
  await f.run();
  expect(f.events.filter(e => e.type === "external-tool").at(-1)).toMatchObject({id:"child", status:"completed",output:"PONG"});
});

it("keeps a known child's identity when a later frame only supplies a descriptive title", async () => {
  const f = await fixture("droid", [...launch,
    task({name:undefined,title:"Indexing",status:"completed",rawOutput:{text:"indexed"}})], "late");
  await f.run();
  expect(f.events.filter(e => e.type === "external-tool").at(-1)).toMatchObject({id:"child", name:"Task", status:"completed",output:"indexed"});
});

it("keeps unnamed result-less Droid updates from completing a known task early", async () => {
  const f = await fixture("droid", [launch[0]!,launch[1]!,
    task({name:undefined,status:"completed",content:[],rawInput:{prompt:"private"}}),done],"late");
  await f.run();
  const tools = f.events.filter(event => event.type === "external-tool");
  expect(tools.filter(tool => tool.status === "completed")).toHaveLength(1);
  expect(tools.at(-1)).toMatchObject({status:"completed",output:"PONG"});
  expect(JSON.stringify(tools)).not.toContain("private");
});

it("routes a Droid refusal without a name to its pending Task", async () => {
  const f = await fixture("droid", [launch[0]!,
    task({name:undefined,status:"failed",rawInput:{prompt:"private"},rawOutput:{text:"Denied"}})]);
  await f.run();
  const tools = f.events.filter(event => event.type === "external-tool");
  expect(tools.at(-1)).toMatchObject({name:"Task",status:"failed",output:"Denied"});
  expect(JSON.stringify(tools)).not.toContain("private");
});

it("lets a new Droid prompt reuse the same call id after resume", async () => {
  const f = await fixture("droid", [...launch,done,task({status:"in_progress"})]);
  await f.run();
  await f.run();
  expect(f.events.filter(event => event.type === "external-tool" && event.status === "completed")).toHaveLength(2);
  expect(f.events.filter(event => event.type === "completed")).toHaveLength(2);
  expect((await f.rows()).filter(row => row.method === "session/load")).toHaveLength(1);
  expect(f.saved.map(record => !!record.pending)).toEqual([true,false,true,false]);
});

it("keeps a second Droid child active across stale progress, foreign sessions and late results", async () => {
  const f = await fixture("droid", [
    task({status:"in_progress"}), task({status:"in_progress"},"native","second"),
    done, task({status:"in_progress"}), task({status:"failed",rawOutput:{text:"ignore"}},"other","second"),
    task({status:"completed",rawOutput:{text:"ignore"},_meta:{isReplay:true}},"native","second"),
    task({status:"completed",name:undefined,title:"Index",rawOutput:{text:"ok"}},"native","second"),
  ], "siblings");
  await f.run();
  const tools = f.events.filter(event => event.type === "external-tool");
  expect(tools.map(event => [event.id,event.status])).toEqual([
    ["child","running"],["second","running"],["child","completed"],["second","completed"],
  ]);
  expect(tools.at(-1)).toMatchObject({name:"Task",output:"ok"});
  expect(f.saved.map(record => !!record.pending)).toEqual([true,false]);
});

const droidText = (sessionId: string, text: string) => ({
  method:"session/update",params:{sessionId,update:{
    sessionUpdate:"agent_message_chunk",content:{type:"text",text},
  }},
});
const droidTitle = (sessionId: string, title: string) => ({
  method:"session/update", params:{sessionId,update:{sessionUpdate:"session_info_update",title}},
});

it("keeps a Droid Task on its root amid worker titles, prompts, results and terminal events",async()=>{
  const f=await fixture("droid",[
    ...launch, droidTitle("native","root title"), droidTitle("linked","worker title"),
    droidText("linked","private prompt"),
    task({status:"completed",rawOutput:{text:"unrelated"}},"linked"),
    {method:"yomni/completed",params:{sessionId:"linked",stopReason:"end_turn"}},
    task({status:"in_progress"}), done, droidText("native","result"),
  ]);
  await f.run();
  expect(f.saved.map(item=>[item.threadId,!!item.pending])).toEqual([["native",true],["native",false]]);
  expect(f.events.filter(event=>event.type==="session-title")).toEqual([{type:"session-title",title:"root title"}]);
  expect(f.events.filter(event=>event.type==="text-delta")).toEqual([{type:"text-delta",text:"result"}]);
  const tasks=f.events.filter(event=>event.type==="external-tool");
  expect(tasks[0]?.status).toBe("running");
  expect(tasks.at(-1)).toMatchObject({status:"completed",output:"PONG"});
  expect(f.events.at(-1)).toEqual({type:"completed"});
  expect(JSON.stringify(f.events)).not.toMatch(/private|worker title|unrelated/);
});

it("uses the new Droid root for an edited first input, ignoring old root activity",async()=>{
  const f=await fixture("droid",[droidText("native","first"), droidText("native-2","second")],"edited");
  await f.run();
  await f.run();
  expect(f.events.filter(event=>event.type==="text-delta").map(event=>event.text)).toEqual(["first","second"]);
  expect(f.saved.map(record=>record.threadId)).toEqual(["native","native","native-2","native-2"]);
  const rows=await f.rows();
  expect(rows.filter(row=>row.method==="session/new")).toHaveLength(2);
  expect(rows.filter(row=>row.method==="session/prompt").map(row=>row.params.sessionId)).toEqual(["native","native-2"]);
  expect(f.events.filter(event=>event.type==="completed")).toHaveLength(2);
});

it("reports an explicitly opened Droid worker when no root is present",async()=>{
  const f=await fixture("droid",[
    droidText("elsewhere","outside"), task({status:"in_progress"},"worker"),
    task({status:"completed",rawOutput:{text:"worker result"}},"worker"), droidText("worker","here"),
  ],"orphan");
  f.saved.push({threadId:"worker",lastMessageId:"one", requireSameThread:true});
  await f.run();
  expect((await f.rows()).find(row=>row.method==="session/load")?.params.sessionId).toBe("worker");
  expect(f.saved.map(record=>record.threadId)).toEqual(["worker","worker","worker"]);
  expect(f.events.filter(event=>event.type==="external-tool").map(event=>event.status)).toEqual(["running","completed"]);
  expect(f.events.filter(event=>event.type==="text-delta").map(event=>event.text)).toEqual(["here"]);
  expect(f.events.at(-1)).toEqual({type:"completed"});
});
