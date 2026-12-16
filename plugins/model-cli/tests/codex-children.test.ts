import { expect, it, vi } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";
import { CodexRuntime } from "../src/protocols/codex-runtime";
import { CodexThreadOwners } from "../src/codex-thread-ownership";
import { systemCodexHome } from "../src/native-session-home";
import type { AskNative } from "../src/protocols/native-questions";

const item = (type:string, fields:object, threadId="main", turnId="p") => ({
  method:"item/started",params:{threadId,turnId,item:{type,id:"announcement",...fields}},
});
const spawn = (agentThreadId="child") => item("subAgentActivity",{agentThreadId,kind:"started",agentPath:"root/check"});
const turn = (threadId="child",id="h",status?:string) => ({
  method:status?"turn/completed":"turn/started",params:{threadId,turn:{id,status}},
});
const approve = (threadId="child",turnId?:string,id=7) => ({
  method:"item/commandExecution/requestApproval",id,params:{threadId,turnId,itemId:"tool",command:"test"},
});
const answer = (threadId="child",turnId="h",text="child result") => ({
  method:"item/completed", params:{threadId,turnId,item:{id:"reply",type:"agentMessage",phase:"final_answer",text}},
});
const parentEnd=turn("main","p","completed");

function run(early:RpcMessage[]=[],options:{hold?:boolean;history?:number;decline?:boolean;locked?:boolean;
  onResume?:RpcMessage[];read?:(params:unknown)=>Promise<unknown>;ask?:AskNative}={}) {
  const controller = new AbortController();
  const saved: ThreadBinding[] = [];
  const events: AgentEvent[] = [];
  const interrupts: object[] = [];
  const calls: string[] = [];
  const owners = new CodexThreadOwners();
  if(options.locked) owners.open(systemCodexHome()).claim("child");
  let emit!: (m:RpcMessage)=>void;
  const hostApproval=vi.fn(async (_params:unknown,context:{signal:AbortSignal})=>
    options.hold ? new Promise<boolean>(resolve=>context.signal.addEventListener("abort",()=>resolve(true))) : !options.decline);
  const reply=vi.fn(),reject=vi.fn();
  const ask=vi.fn(async()=>({kind:"answers" as const,answers:[{questionId:"q1",optionIds:["o1"]}]}));
  let ready!:()=>void;
  const started=new Promise<void>(resolve=>{ready=resolve;});
  const rpc:AgentRpc={
    subscribe(fn){emit=fn;return ()=>{};},close(){},reply,reject,notify(){},
    async request<T>(method:string,params?:unknown):Promise<T>{
      calls.push(method);
      if(method==="thread/resume")options.onResume?.forEach(emit);
      if(method==="thread/read")return await options.read?.(params) as T;
      if(method==="thread/start"||method==="thread/resume")
        return {thread:{id:"main",turns:[{items:Array.from({length:options.history??0},(_,i)=>({
          type:"collabAgentToolCall",tool:"spawnAgent",receiverThreadIds:["old"+i],
        }))}]}} as T;
      if(method==="turn/start"){early.forEach(emit);return {turn:{id:"p"}} as T;}
      if(method==="turn/interrupt") interrupts.push(params as object);
      return {} as T;
    },
  };
  const runtime=new CodexRuntime({
    connect:async()=>rpc,approve:hostApproval,ask:options.ask??ask,codexThreads:owners,
    load:async()=>options.history?{threadId:"main",lastMessageId:"first",requireSameThread:true}:undefined,
    save:async(_,b)=>{saved.push(b);if(b.pendingTurnId)ready();},
  },{profileId:"test",model:"m",reasoningEffort:"none"});
  const result=(async()=>{
    for await(const event of runtime.run({
      sessionId:"s" as ModelRequest["sessionId"],runId:"r" as ModelRequest["runId"],
      signal:controller.signal,tools:[],messages:(options.history?["first","next"]:["first"]).map(id=>({
        id,role:"user",content:id,createdAt:"",
      })),
    })) events.push(event);
  })().then(()=>"ok",error=>String(error));
  return {started,send:(...frames:RpcMessage[])=>frames.forEach(emit),controller,saved,events,interrupts,result,
    hostApproval,ask,reply,reject,owners,calls};
}

const announcements:Record<string,RpcMessage>={
  activity:spawn(),
  collab:{...item("collabAgentToolCall",{tool:"spawnAgent",receiverThreadIds:["child"],status:"failed"}),method:"item/completed"},
  wait:item("collabAgentToolCall",{tool:"wait",receiverThreadIds:["child","child"]}),
  source:{method:"thread/started",params:{thread:{id:"child",source:{subAgent:{thread_spawn:{parent_thread_id:"main"}}}}}},
};

it.each(Object.entries(announcements))("routes a %s helper to its chat before the parent start receipt",async(_,frame)=>{
  const f=run([frame,turn(),approve()],{decline:true});
  await f.started;
  await vi.waitFor(()=>expect(f.reply.mock.calls.length+f.reject.mock.calls.length).toBe(1));
  f.send(answer(),turn("child","h","completed"),answer("main","p","parent result"),parentEnd);
  expect(await f.result).toBe("ok");
  expect(f.hostApproval).toHaveBeenCalledOnce();
  expect(f.reply).toHaveBeenCalledWith(7,{decision:"decline"});
  expect(f.events.filter(e=>e.type==="text-delta")).toEqual([{type:"text-delta",text:"parent result"}]);
  expect(f.events).toContainEqual(expect.objectContaining({type:"external-tool",name:"subAgent",status:"completed",output:"child result"}));
  expect(f.saved.at(-1)).toMatchObject({threadId:"main",lastTurnId:"p"});
});

it.each([
  ["another thread",item("subAgentActivity",{agentThreadId:"child"},"unknown")],
  ["old turn",item("subAgentActivity",{agentThreadId:"child"},"main","past")],
  ["root",item("subAgentActivity",{agentThreadId:"child",agentPath:"/root/"})],
  ["not found",item("collabAgentToolCall",{tool:"wait",receiverThreadIds:["child"],agentsStates:{child:{status:"notFound"}}})],
  ["history",{...spawn(),params:{...spawn().params,_meta:{isReplay:true}}}],
  ["another owner",spawn()],
] as const)("does not adopt a helper from %s",async(name,frame)=>{
  const f=run([frame,turn(),approve(),answer(),turn("child","h","completed")],{locked:name==="another owner"});
  await f.started;
  f.send(parentEnd);
  expect(await f.result).toBe("ok");
  expect(f.hostApproval).not.toHaveBeenCalled();
  expect(f.reject).toHaveBeenCalledOnce();
  expect(JSON.stringify(f.events)).not.toContain("child result");
});

it("does not merge nested or snake-case foreign answers into the parent",async()=>{
  const f=run();
  await f.started;
  for(const fields of [{thread_id:"unknown"},{thread:{id:"unknown"}},{threadId:"main",thread_id:"other"}])
    f.send({method:"item/agentMessage/delta",params:{...fields,delta:"foreign"}});
  f.send(parentEnd);
  expect(await f.result).toBe("ok");
  expect(f.events).toEqual([{type:"completed"}]);
});

it.each([50,500])("stops only live turns, ignoring %i historical references",async history=>{
  const f=run([],{history});
  await f.started;
  f.send({...turn("old1","old"),params:{...turn("old1","old").params,_meta:{isReplay:true}}},
    spawn(),turn(),turn(),spawn("done"),turn("done","done"),turn("done","done","completed"));
  f.controller.abort();
  f.send(spawn("late"),turn("late","late"),approve("late","late"));
  expect(await f.result).not.toBe("ok");
  expect(f.interrupts).toHaveLength(3);
  expect(f.calls).not.toContain("thread/read");
  expect(f.interrupts).toEqual(expect.arrayContaining([
    {threadId:"main",turnId:"p"},{threadId:"child",turnId:"h"},{threadId:"late",turnId:"late"},
  ]));
  expect(f.saved.at(-1)?.pending).toBe(true);
  expect(f.hostApproval).not.toHaveBeenCalled();
});

it.each(["resume","start","live"])("recovers an active historical helper during %s without replaying its prompt",async phase=>{
  const frames=[turn("old1"),approve("old1","h")];
  const f=run(phase==="start"?frames:[],{history:3,onResume:phase==="resume"?frames:[],decline:true});
  await f.started;
  if(phase==="live")f.send(...frames);
  await vi.waitFor(()=>expect(f.reply.mock.calls.length+f.reject.mock.calls.length).toBe(1));
  f.send(answer("old1"),turn("old1","h","completed"),parentEnd);
  expect(await f.result).toBe("ok");
  expect(f.reply).toHaveBeenCalledWith(7,{decision:"decline"});
  expect(f.events).toContainEqual(expect.objectContaining({name:"subAgent",status:"completed",output:"child result"}));
  expect(f.calls).toEqual(["thread/resume","turn/start"]);
});

it("does not adopt a child approval merely because its ID appears in history",async()=>{
  const f=run([approve("old1","h"),answer("old1")],{history:3});
  await f.started;
  f.send(parentEnd);
  expect(await f.result).toBe("ok");
  expect(f.reject).toHaveBeenCalledOnce();
  expect(f.hostApproval).not.toHaveBeenCalled();
  expect(f.events).toEqual([{type:"completed"}]);
});

const metadata=(id="child",parent="main")=>({
  thread:{id,source:{subAgent:{thread_spawn:{parent_thread_id:parent}}}},
});

it.each([true,false])("only interrupts proven descendants when stopped during verification (owned=%s)",async owned=>{
  let resolve!:(value:unknown)=>void;
  const waiting=new Promise<unknown>(done=>{resolve=done;});
  const f=run([],{history:1,read:()=>waiting});
  await f.started;
  f.send(turn(),approve());
  f.controller.abort();
  resolve(metadata("child",owned?"main":"someone"));
  expect(await f.result).not.toBe("ok");
  expect(f.interrupts).toEqual([{threadId:"main",turnId:"p"},...(owned?[{threadId:"child",turnId:"h"}]:[])]);
  expect(f.saved.at(-1)?.pending).toBe(true);
  expect(f.hostApproval).not.toHaveBeenCalled();
});

it("does not issue a child metadata probe for replayed starts",async()=>{
  const f=run([],{history:1,read:async()=>metadata()});
  await f.started;
  f.send({...turn(),params:{...turn().params,_meta:{isReplay:true}}},approve(),parentEnd);
  expect(await f.result).toBe("ok");
  expect(f.calls).not.toContain("thread/read");
  expect(f.hostApproval).not.toHaveBeenCalled();
});

it("saves the parent while a slow metadata lookup is pending and finishes if proof fails",async()=>{
  let resolve!:(value:unknown)=>void;
  const waiting=new Promise<unknown>(done=>{resolve=done;});
  const f=run([],{history:1,read:()=>waiting});
  await f.started;
  f.send(turn(),approve(),parentEnd);
  await vi.waitFor(()=>expect(f.saved.at(-1)?.lastTurnId).toBe("p"));
  expect(f.events.some(e=>e.type==="completed")).toBe(false);
  resolve({});
  expect(await f.result).toBe("ok");
  expect(f.reject).toHaveBeenCalledOnce();
  expect(f.events).toEqual([{type:"completed"}]);
});

it("verifies a live helper omitted from resume without loading the entire history",async()=>{
  const read=vi.fn(async(_params:unknown)=>metadata());
  const f=run([turn(),turn(),approve()],{history:1,read,decline:true});
  await f.started;
  await vi.waitFor(()=>expect(f.reply.mock.calls.length+f.reject.mock.calls.length).toBe(1));
  f.send(answer(),turn("child","h","completed"),parentEnd);
  expect(await f.result).toBe("ok");
  expect(read).toHaveBeenCalledExactlyOnceWith({threadId:"child",includeTurns:false});
  expect(f.reply).toHaveBeenCalledWith(7,{decision:"decline"});
  expect(f.calls.filter(c=>c==="turn/start")).toHaveLength(1);
});

it("keeps the parent checkpoint and queued result while metadata is in flight",async()=>{
  let resolve!:(value:unknown)=>void;
  const waiting=new Promise<unknown>(done=>{resolve=done;});
  const f=run([],{history:1,read:()=>waiting});
  await f.started;
  f.send(turn(),parentEnd,answer(),turn("child","h","completed"));
  resolve(metadata());
  expect(await f.result).toBe("ok");
  expect(f.events.at(-2)).toMatchObject({name:"subAgent",status:"completed",output:"child result"});
  expect(f.saved.at(-1)?.lastTurnId).toBe("p");
});

it.each(["unknown","another parent","wrong id","another owner","unavailable"])(
  "rejects recovered helper with %s",async kind=>{
    const read=vi.fn(async()=>{
      if(kind==="unavailable")throw new Error("unavailable");
      if(kind==="another parent")return metadata("child","another");
      if(kind==="wrong id")return metadata("other");
      return kind==="unknown"?{}:metadata();
    });
    const f=run([turn(),approve(),answer()],{history:1,read,locked:kind==="another owner"});
    await f.started;
    f.send(parentEnd);
    expect(await f.result).toBe("ok");
    expect(f.hostApproval).not.toHaveBeenCalled();
    expect(f.reject).toHaveBeenCalledOnce();
    expect(f.events).toEqual([{type:"completed"}]);
    expect(f.interrupts).toHaveLength(0);
  },
);

const question=(threadId="main",turnId="p",id:string|number=0)=>({
  method:"item/tool/requestUserInput",id,params:{threadId,turnId,itemId:"ask",
    questions:[{id:"region",question:"Where?",options:[{label:"Local"}]}]},
});
const resolved=(threadId="main",turnId="p",requestId:string|number=0)=>({
  method:"serverRequest/resolved",params:{threadId,turnId,requestId},
});

it.each(["parent","child","restored"])("never opens an already withdrawn %s question",async kind=>{
  const child=kind!=="parent";
  const thread=child?"child":"main",id=child?"h":"p";
  const f=run([...(kind==="child"?[spawn()]:[]),...(child?[turn()]:[]),
    question(thread,id),resolved(thread,id),question(thread,id)],
    kind==="restored"?{history:1,read:async()=>metadata()}:{});
  await f.started;
  await new Promise<void>(resolve=>setImmediate(resolve));
  if(child)f.send(turn("child","h","completed"));
  f.send(parentEnd);
  expect(await f.result).toBe("ok");
  expect(f.ask).not.toHaveBeenCalled();
  expect(f.reply).not.toHaveBeenCalled();
  expect(f.reject).not.toHaveBeenCalled();
});

it.each(["parent","child"])("ignores another turn or typed ID withdrawing a live %s question",async kind=>{
  let release!:()=>void;
  let signal:AbortSignal|undefined;
  const child=kind==="child",thread=child?"child":"main",id=child?"h":"p";
  const f=run([...(child?[spawn(),turn()]:[]),question(thread,id)],{
    ask:async(_key,_questions,cancel)=>{
      signal=cancel;
      await new Promise<void>(done=>{release=done;});
      return {kind:"answers",answers:[{questionId:"q1",optionIds:["o1"]}]};
    },
  });
  await f.started;
  await vi.waitFor(()=>expect(signal).toBeDefined());
  f.send(resolved(thread,"previous"),resolved(thread,id,"0"),resolved("unknown",id));
  await new Promise<void>(done=>setImmediate(done));
  const cancelled=signal?.aborted;
  release();
  await new Promise<void>(done=>setImmediate(done));
  if(child)f.send(turn("child","h","completed"));
  f.send(parentEnd);
  expect(await f.result).toBe("ok");
  expect(cancelled).toBe(false);
  expect(f.reply).toHaveBeenCalledOnce();
});

it("retires a pending question when completed even if the presentation ignores cancellation",async()=>{
  let release!:()=>void;
  let signal:AbortSignal|undefined;
  const f=run([question()],{ask:async(_key,_questions,cancel)=>{
    signal=cancel;
    await new Promise<void>(done=>{release=done;});
    return {kind:"answers",answers:[{questionId:"q1",optionIds:["o1"]}]};
  }});
  await f.started;
  await vi.waitFor(()=>expect(signal).toBeDefined());
  f.send(parentEnd);
  await new Promise<void>(done=>setImmediate(done));
  const saved=f.saved.at(-1)?.lastTurnId;
  release();
  expect(await f.result).toBe("ok");
  expect(saved).toBe("p");
  expect(signal?.aborted).toBe(true);
  expect(f.reply).not.toHaveBeenCalled();
});

it.each(["resolved","parent ended","child ended","disconnect"])(
  "discards a queued Codex MCP form on %s without replying",async scenario=>{
    const child=scenario==="child ended";
    const form={method:"mcpServer/elicitation/request",id:0,params:{
      threadId:child?"child":"main",turnId:child?"h":"p",mode:"form",serverName:"Test",message:"Pick",
      requestedSchema:{type:"object",properties:{region:{type:"string",title:null,description:null,enum:["us","eu"]}},required:null},
    }};
    const closed={method:"connection/closed",params:{message:"disconnected"}};
    const f=run([...(child?[spawn(),turn()]:[]),form,
      child?turn("child","h","completed"):scenario==="disconnect"?closed:scenario==="resolved"?resolved():parentEnd]);
    await f.started;
    if(child||scenario==="resolved")f.send(parentEnd);
    if(scenario==="disconnect")expect(await f.result).toContain("disconnected");
    else expect(await f.result).toBe("ok");
    expect(f.ask).not.toHaveBeenCalled();
    expect(f.reply).not.toHaveBeenCalled();
    expect(f.reject).not.toHaveBeenCalled();
  },
);

it("closes a child question independently while another parent tool completes",async()=>{
  let signal:AbortSignal|undefined;
  let finish!:()=>void;
  const f=run([spawn(),turn(),question("child","h")],{ask:async(_key,_questions,cancel)=>{
    signal=cancel;
    await new Promise<void>(resolve=>{finish=resolve;});
    return {kind:"answers",answers:[{questionId:"q1",optionIds:["o1"]}]};
  }});
  await f.started;
  await vi.waitFor(()=>expect(signal).toBeDefined());
  f.send({...item("commandExecution",{id:"parallel",status:"completed"}),method:"item/completed"},parentEnd);
  await vi.waitFor(()=>expect(f.saved.at(-1)?.lastTurnId).toBe("p"));
  expect(signal?.aborted).toBe(false);
  f.send(turn("child","h","completed"));
  expect(await f.result).toBe("ok");
  expect(signal?.aborted).toBe(true);
  finish();
  await new Promise<void>(done=>setImmediate(done));
  expect(f.reply).not.toHaveBeenCalled();
});

it("isolates child questions, usage, failure and tool identities from the parent",async()=>{
  const f=run([spawn(),turn()]);
  await f.started;
  f.send({method:"item/tool/requestUserInput",id:0,params:{threadId:"child",turnId:"h",itemId:"ask",questions:[
    {id:"region",header:"Region",question:"Where?",options:[{label:"Local"}]},
  ]}});
  await vi.waitFor(()=>expect(f.reply.mock.calls.length+f.reject.mock.calls.length).toBe(1));
  f.send({method:"thread/tokenUsage/updated",params:{threadId:"child",tokenUsage:{last:{inputTokens:50},modelContextWindow:200}}},
    item("commandExecution",{id:"same",command:"parent"}),item("commandExecution",{id:"same",command:"child"},"child","h"),
    turn("child","h","failed"),parentEnd);
  expect(await f.result).toBe("ok");
  expect(f.reply).toHaveBeenCalledWith(0,{answers:{region:{answers:["Local"]}}});
  expect(f.events.some(e=>e.type==="context-usage")).toBe(false);
  const tools=f.events.filter(e=>e.type==="external-tool");
  expect(new Set(tools.filter(e=>e.name==="commandExecution").map(e=>e.id)).size).toBe(2);
  expect(tools).toContainEqual(expect.objectContaining({name:"subAgent",status:"failed"}));
});

it("refuses malformed helper questions without asking the parent",async()=>{
  const f=run([spawn(),turn()]);
  await f.started;
  f.send({method:"item/tool/requestUserInput",id:0,params:{threadId:"child",turnId:"h",
    questions:[{id:"region",question:"Where?",options:[{label:"Local"}]}]}});
  await vi.waitFor(()=>expect(f.reject).toHaveBeenCalledOnce());
  f.send(turn("child","h","completed"),parentEnd);
  expect(await f.result).toBe("ok");
  expect(f.ask).not.toHaveBeenCalled();
});

it("interrupts only remaining descendants after the parent checkpoint",async()=>{
  const f=run([spawn(),turn(),item("subAgentActivity",{agentThreadId:"nested"},"child","h"),
    turn("nested","n"),spawn("sibling"),turn("sibling","s"),turn("child","h","completed")]);
  await f.started;
  f.send(parentEnd);
  await vi.waitFor(()=>expect(f.saved.at(-1)?.lastTurnId).toBe("p"));
  f.controller.abort();
  expect(await f.result).not.toBe("ok");
  expect(f.interrupts).toEqual([{threadId:"nested",turnId:"n"},{threadId:"sibling",turnId:"s"}]);
  expect(f.saved.at(-1)?.pending).toBeFalsy();
});

it("saves the parent before a late child finishes without losing its result",async()=>{
  const f=run([spawn(),turn()]);
  await f.started;
  f.send(parentEnd);
  await vi.waitFor(()=>expect(f.saved.at(-1)?.lastTurnId).toBe("p"));
  const premature=f.events.some(e=>e.type==="completed");
  f.send(answer(),turn("child","h","completed"));
  expect(await f.result).toBe("ok");
  expect(premature).toBe(false);
  expect(f.events.at(-1)).toEqual({type:"completed"});
  expect(f.events.at(-2)).toMatchObject({name:"subAgent",input:{description:"check"},status:"completed",output:"child result"});
});

it("keeps separate starting receivers for parent and child waits with the same item ID",async()=>{
  const wait=(threadId:string,turnId:string,target:string,done=false)=>({
    method:done?"item/completed":"item/started",
    params:{threadId,turnId,item:{id:"same",type:"collabAgentToolCall",tool:"wait",
      status:done?"completed":"inProgress",receiverThreadIds:done?[]:[target],
      agentsStates:done?{[target]:{status:"completed",message:target+" result"}}:{}}}
  });
  const f=run([spawn(),turn()]);
  await f.started;
  f.send(wait("main","p","a"),wait("child","h","b"),wait("main","p","a",true),wait("child","h","b",true),
    turn("child","h","completed"),parentEnd);
  expect(await f.result).toBe("ok");
  const waits=f.events.filter(e=>e.type==="external-tool"&&e.name==="wait_agent");
  expect(waits).toHaveLength(4);
  expect(waits[2]).toMatchObject({id:"same",output:"a result"});
  expect(waits[3]).toMatchObject({id:"codex-helper-1/same",output:"b result"});
});

it("withdraws only the helper's approval on completion",async()=>{
  const f=run([spawn(),turn(),approve()],{hold:true});
  await f.started;
  await vi.waitFor(()=>expect(f.reject.mock.calls.length+f.hostApproval.mock.calls.length).toBe(1));
  f.send(turn("child","h","interrupted"),parentEnd);
  expect(await f.result).toBe("ok");
  expect(f.hostApproval).toHaveBeenCalledOnce();
  expect(f.hostApproval.mock.calls[0]![1].signal.aborted).toBe(true);
  expect(f.reply).not.toHaveBeenCalled();
});

const childActivity=(kind:string,id="signal",agentThreadId="child",thread="main",ownerTurn="p")=>({
  method:"item/completed",
  params:{threadId:thread,turnId:ownerTurn,item:{type:"subAgentActivity",id,kind,agentThreadId,agentPath:"/root/check"}},
});
const retired=childActivity("interrupted");
const interacted=childActivity("interacted","followup");
function helperRows(f:ReturnType<typeof run>) {
  return f.events.filter((event):event is Extract<AgentEvent,{type:"external-tool"}>=>event.type==="external-tool"&&event.name==="subAgent");
}
// A missing child receipt must not make a test wait on the runtime's 30-minute guard.
async function finishChildren(f:ReturnType<typeof run>){
  try{
    await vi.waitFor(()=>expect(f.events.at(-1)?.type).toBe("completed"),{timeout:700,interval:10});
    expect(await f.result).toBe("ok");
  } finally {
    f.controller.abort();
    await f.result;
  }
}
it.each(["live","early","after-parent"])("settles the interrupted child without a second terminal event (%s)",async when=>{
  const f=run([spawn(),turn(),...(when==="early"?[retired]:[])]);
  await f.started;
  if(when==="after-parent")f.send(parentEnd);
  if(when!=="early") f.send(retired);
  if(when!=="after-parent") f.send(parentEnd);
  await finishChildren(f);
  expect(helperRows(f).map(e=>e.status)).toEqual(["running","failed"]);
  expect(f.saved.at(-1)).toMatchObject({threadId:"main",lastTurnId:"p"});
  expect(f.interrupts).toHaveLength(0);
});
it("does not reopen a retired child for a queued interaction or late child frames",async()=>{
  const f=run([spawn(),turn(),retired,interacted,answer(),approve(),turn("child","h","completed"),parentEnd]);
  await finishChildren(f);
  expect(helperRows(f).at(-1)).toMatchObject({status:"failed",output:""});
  expect(f.hostApproval).not.toHaveBeenCalled();
  expect(f.reject).toHaveBeenCalledOnce();
});
it.each(["parent-first","child-first","interrupt-in-flight"])("keeps the follow-up turn after a delayed or duplicate interruption (%s)",async mode=>{
  const oldEnd=turn("child","h","interrupted");
  const before=mode==="parent-first"?[retired,interacted]:mode==="child-first"?[oldEnd]:[{...retired,method:"item/started"},oldEnd];
  const f=run([spawn(),turn(),...before,turn("child","next"),retired,interacted,
    oldEnd,answer("child","next","new result"),turn("child","next","completed"),parentEnd]);
  await finishChildren(f);
  expect(helperRows(f).map(e=>e.status)).toEqual(["running","failed","running","completed"]);
  expect(helperRows(f).at(-1)).toMatchObject({output:"new result"});
});
it.each(["approval","question"])("withdraws only the interrupted child's %s immediately",async mode=>{
  let cancelled:AbortSignal|undefined;
  const f=run([spawn(),turn(),mode==="approval"?approve():question("child","h")],{
    hold:true,ask:async(_,__,signal)=>{
      cancelled=signal;
      await new Promise<void>(resolve=>signal!.addEventListener("abort",()=>resolve(),{once:true}));
      return {kind:"answers",answers:[]};
    }
  });
  try{
    await f.started;
    await vi.waitFor(()=>expect(cancelled??f.hostApproval.mock.calls[0]?.[1].signal).toBeDefined());
    f.send(retired,parentEnd);
    await finishChildren(f);
    expect((cancelled??f.hostApproval.mock.calls[0]?.[1].signal)?.aborted).toBe(true);
    expect(f.reply).not.toHaveBeenCalled();
  }finally{f.controller.abort();await f.result;}
});
it.each(["replay","stale","root","started","unscoped","sibling"])("ignores a %s interruption that cannot settle this child",async mode=>{
  const bad=mode==="replay"?{...retired,params:{...retired.params,_meta:{isReplay:true}}}:
    mode==="stale"?childActivity("interrupted","old","child","main","old"):
    mode==="root"?{...retired,params:{...retired.params,item:{...retired.params.item,agentPath:"/root/"}}}:
    mode==="started"?{...retired,method:"item/started"}:
    mode==="unscoped"?{...retired,params:{...retired.params,turnId:undefined}}:
    childActivity("interrupted","other","child","other","x");
  const f=run([spawn(),turn(),spawn("other"),turn("other","x"),bad,turn("other","x","completed"),
    answer(),turn("child","h","completed"),parentEnd]);
  await finishChildren(f);
  expect(helperRows(f).at(-1)).toMatchObject({status:"completed",output:"child result"});
});
it("lets a nested parent retire its own helper while a sibling still finishes",async()=>{
  const f=run([spawn(),turn(),item("subAgentActivity",{agentThreadId:"nested",kind:"started"},"child","h"),
    turn("nested","n"),spawn("sibling"),turn("sibling","s"),
    childActivity("interrupted","halt","nested","child","h"),turn("child","h","completed"),parentEnd,
    answer("sibling","s","ok"),turn("sibling","s","completed")]);
  await finishChildren(f);
  expect(helperRows(f).slice(-3)).toMatchObject([{status:"failed"},{status:"completed"},{status:"completed",output:"ok"}]);
});

it("ends a deferred helper only after its paginated resume proves ownership", async()=>{
  let resolve!:(result:unknown)=>void;
  const read=new Promise<unknown>(done=>{resolve=done;});
  const f=run([],{history:1,read:()=>read});
  await f.started;
  f.send(turn(),retired,approve(),parentEnd);
  resolve(metadata());
  await finishChildren(f);
  expect(f.hostApproval).not.toHaveBeenCalled();
  expect(helperRows(f).map(e=>e.status)).toEqual(["running","failed"]);
  expect(f.reject).toHaveBeenCalledOnce();
});
it("does not mistake a second interruption for a retired helper's older turn",async()=>{
  const f=run([spawn(),turn(),turn("child","h","interrupted"),interacted,turn("child","next"),
    childActivity("interrupted","second"),parentEnd]);
  await finishChildren(f);
  expect(helperRows(f).map(e=>e.status)).toEqual(["running","failed","running","failed"]);
});
it("does not wait for a queued follow-up that starts no turn",async()=>{
  const f=run([spawn(),turn(),retired,interacted,interacted,parentEnd]);
  await finishChildren(f);
  expect(helperRows(f)).toHaveLength(2);
  expect(f.calls).not.toContain("thread/read");
});
it("does not revive children from start and interaction items alone",async()=>{
  const f=run([spawn(),retired,interacted,parentEnd]);
  await finishChildren(f);
  expect(helperRows(f)).toEqual([]);
});

const closedCommand=(id="tool",threadId="main",turnId="p",kind="commandExecution")=>({
  method:"item/completed",params:{threadId,turnId,item:{type:kind,id,status:"completed",command:"test",exitCode:0}},
});
it.each(["parent","child","rewrite","file"])("withdraws only the approval of a finished %s call while the question remains active",async mode=>{
  const child=mode==="child",thread=child?"child":"main",id=child?"h":"p";
  const kind=mode==="file"?"fileChange":"commandExecution";
  const request={...approve(thread,id),method:"item/"+kind+"/requestApproval"};
  let waiting:AbortSignal|undefined;
  const f=run([...(child?[spawn(),turn()]:[]),question(thread,id),request],{
    hold:true,ask:async(_,__,signal)=>{
      waiting=signal;
      await new Promise<void>(done=>signal!.addEventListener("abort",()=>done(),{once:true}));
      return null;
    },
  });
  try{
    await f.started;
    await vi.waitFor(()=>expect(f.hostApproval).toHaveBeenCalledOnce());
    const approval=f.hostApproval.mock.calls[0]![1].signal;
    const own=closedCommand("tool",thread,id,kind);
    if(mode==="rewrite")own.params.item.command="updated";
    f.send(closedCommand("parallel",thread,id,kind),closedCommand("tool",thread,"old",kind),
      closedCommand("tool",thread,id,kind==="fileChange"?"commandExecution":"fileChange"));
    expect(approval.aborted).toBe(false);
    f.send(own);
    expect(approval.aborted).toBe(true);
    expect(waiting?.aborted).toBe(false);
    f.send(resolved(thread,id));
    expect(waiting?.aborted).toBe(true);
    if(child) f.send(turn(thread,id,"completed"));
    f.send(parentEnd);
    await finishChildren(f);
    expect(f.reply).not.toHaveBeenCalled();
    expect(f.reject).not.toHaveBeenCalled();
  }finally{f.controller.abort();await f.result;}
});
it.each([
  { decisions: ["accept", "cancel"], decline: true, expected: "cancel", prompts: 1 },
  { decisions: ["accept", "decline", "cancel"], decline: true, expected: "decline", prompts: 1 },
  { decisions: ["acceptForSession", "decline"], decline: false, expected: "decline", prompts: 0 },
  { decisions: [{ applyNetworkPolicyAmendment: {} }, "cancel"], decline: false, expected: "cancel", prompts: 0 },
  { decisions: ["acceptForSession"], decline: false, expected: null, prompts: 0 },
  { decisions: ["accept"], decline: true, expected: null, prompts: 1 },
  { decisions: ["accept", "acceptForSession"], decline: false, expected: "accept", prompts: 1 },
  { decisions: [], decline: false, expected: null, prompts: 0 },
  { decisions: null, decline: false, expected: "accept", prompts: 1 },
])("honors the offered command decisions with one-shot approval only (%j)", async spec => {
  const request = approve("main", "p");
  Object.assign(request.params, { availableDecisions: spec.decisions });
  const f = run([request, request], spec);
  try {
    await f.started;
    await vi.waitFor(() => expect(f.reply.mock.calls.length + f.reject.mock.calls.length).toBe(1));
    expect(f.hostApproval).toHaveBeenCalledTimes(spec.prompts);
    if (spec.expected) expect(f.reply).toHaveBeenCalledWith(7, { decision: spec.expected });
    else expect(f.reject).toHaveBeenCalledWith(7, expect.any(String));
    f.send(parentEnd);
    await finishChildren(f);
  } finally { f.controller.abort(); await f.result; }
});

it.each(["network", "writeStdin"])("uses a separate action for a %s callback without fabricating a running tool", async kind => {
  const request = approve("main", "p");
  Object.assign(request.params, kind === "network"
    ? { networkApprovalContext: { host: "example.invalid", protocol: "https" } }
    : { kind, approvalId: "callback" });
  const f = run([request]);
  try {
    await f.started;
    await vi.waitFor(() => expect(f.reply).toHaveBeenCalledOnce());
    expect(f.hostApproval.mock.calls[0]).toEqual([request.params, expect.anything(), undefined]);
    f.send(parentEnd);
    await finishChildren(f);
    expect(f.events.map(e => e.type)).toEqual(["completed"]);
  } finally { f.controller.abort(); await f.result; }
});

const mcpAction = (extra: Record<string, unknown> = {}, id: number | string = 7): RpcMessage => ({
  method: "mcpServer/elicitation/request", id,
  params: { threadId: "main", turnId: "p", serverName: "docs", message: "Publish report?",
    mode: "form", requestedSchema: { type: "object", properties: {} },
    _meta: { codex_approval_kind: "mcp_tool_call", persist: ["session"] }, ...extra },
});

it.each([false, true])("routes a fieldless MCP approval to the action provider exactly once (cancel %s)", async decline => {
  const req = mcpAction();
  const f = run([req, req], { decline });
  try {
    await f.started;
    await vi.waitFor(() => expect(f.reply).toHaveBeenCalledOnce());
    expect(f.ask).not.toHaveBeenCalled();
    expect(f.hostApproval).toHaveBeenCalledOnce();
    expect(f.hostApproval.mock.calls[0]![0]).toEqual({ serverName: "docs", message: "Publish report?" });
    expect(f.reply).toHaveBeenCalledWith(7, decline
      ? { action: "cancel", content: null, _meta: { codex_approval_cancellation_reason: "user" } }
      : { action: "accept", content: null, _meta: null });
    f.send(req, parentEnd);
    await finishChildren(f);
    expect(f.events.map(e => e.type)).toEqual(["completed"]);
    expect(f.reply).toHaveBeenCalledOnce();
  } finally { f.controller.abort(); await f.result; }
});

it.each([
  { turnId: null }, { mode: "url" }, { serverName: "" }, { message: " " },
  { requestedSchema: { type: "object", properties: [], required: [] } },
  { requestedSchema: { type: "object", properties: {}, required: ["select"] } },
  { requestedSchema: { type: "object", properties: { select: { type: "string" } } } },
])("never turns an incomplete MCP approval into an action (%j)", async params => {
  const f = run([mcpAction(params)]);
  try {
    await f.started;
    await vi.waitFor(() => expect(f.reply).toHaveBeenCalledOnce());
    expect(f.reply).toHaveBeenCalledWith(7, { action: "decline", content: null, _meta: null });
    expect(f.ask).not.toHaveBeenCalled();
    expect(f.hostApproval).not.toHaveBeenCalled();
    f.send(parentEnd);
    await finishChildren(f);
  } finally { f.controller.abort(); await f.result; }
});

it.each(["parent", "child", "no item id", "cancelled"])(
  "retires only the matching MCP approval behind a question (%s)", async mode => {
    const child = mode === "child";
    const threadId = child ? "child" : "main", turnId = child ? "h" : "p";
    const call = (id: string, args: object) => ({ method: "item/completed",
      params: { threadId, turnId, item: { id, type: "mcpToolCall", server: "docs", tool: "publish", arguments: args } } });
    const req = mcpAction({ threadId, turnId, ...(mode === "no item id" ? {} : { itemId: "one" }) });
    let open: AbortSignal | undefined;
    const f = run([...(child ? [spawn(), turn()] : []), question(threadId, turnId), req], {
      hold: true, ask: async (_, __, signal) => {
        open = signal;
        await new Promise<void>(resolve => signal!.addEventListener("abort", () => resolve(), { once: true }));
        return null;
      },
    });
    try {
      await f.started;
      await vi.waitFor(() => expect(f.hostApproval.mock.calls.length + f.reply.mock.calls.length).toBe(1));
      expect(f.hostApproval).toHaveBeenCalledOnce();
      const action = f.hostApproval.mock.calls[0]![1].signal;
      f.send(call("two", { file: "other" }), resolved(threadId, turnId, "7"), resolved(threadId, "older", 7));
      expect(action.aborted).toBe(false);
      if (mode === "cancelled") {
        f.controller.abort();
        expect(await f.result).not.toBe("ok");
      } else {
        f.send(call("one", { file: { file_id: "revised" } }));
        if (mode === "no item id") {
          expect(action.aborted).toBe(false);
          f.send(resolved(threadId, turnId, 7));
        }
        expect(action.aborted).toBe(true);
        expect(open?.aborted).toBe(false);
        f.send(resolved(threadId, turnId), req);
        if (child) f.send(turn(threadId, turnId, "completed"));
        f.send(parentEnd);
        await finishChildren(f);
      }
      expect(action.aborted).toBe(true);
      expect(open?.aborted).toBe(true);
      expect(f.reply).not.toHaveBeenCalled();
    } finally { f.controller.abort(); await f.result; }
  },
);

it.each(["network", "writeStdin"])("keeps a yielded command's later %s approval until its own resolution", async kind => {
  const request = approve("main", "p");
  Object.assign(request.params, kind === "network"
    ? { networkApprovalContext: { host: "example.invalid", protocol: "https" } }
    : { kind, approvalId: "callback" });
  const f = run([closedCommand(), request], { hold: true });
  try {
    await f.started;
    await vi.waitFor(() => expect(f.hostApproval).toHaveBeenCalledOnce());
    const waiting = f.hostApproval.mock.calls[0]![1].signal;
    f.send(closedCommand("different"), closedCommand(), resolved("main", "p", "7"));
    expect(waiting.aborted).toBe(false);
    f.send(resolved("main", "p", 7), request, parentEnd);
    await finishChildren(f);
    expect(waiting.aborted).toBe(true);
    expect(f.reply).not.toHaveBeenCalled();
    expect(f.hostApproval).toHaveBeenCalledOnce();
  } finally { f.controller.abort(); await f.result; }
});

it.each(["resolved","completed","typed","foreign","prior","resolution-first"])("does not reopen a retired approval on %s delivery",async mode=>{
  const request=approve("main","p");
  const end=mode==="completed"?closedCommand():resolved(mode==="foreign"?"other":"main",mode==="prior"?"old":"p",mode==="typed"?"7":7);
  const f=run([...(mode==="resolution-first"?[]:[request]),end,request]);
  try{
    await f.started;
    f.send(answer("main","p","progress"));
    await vi.waitFor(()=>expect(f.events.some(e=>e.type==="text-delta")).toBe(true));
    f.send(parentEnd);
    await finishChildren(f);
    const shouldOpen=["typed","foreign","prior"].includes(mode);
    expect(f.hostApproval).toHaveBeenCalledTimes(shouldOpen?1:0);
    expect(f.reply).toHaveBeenCalledTimes(shouldOpen?1:0);
  }finally{f.controller.abort();await f.result;}
});
it("retains the first approval when the second one completes first and still accepts a retry with a new RPC id",async()=>{
  const first=approve("main","p"),second=approve("main","p",8);
  second.params.itemId="parallel";
  const f=run([first,second],{hold:true});
  try{
    await f.started;
    await vi.waitFor(()=>expect(f.hostApproval).toHaveBeenCalledOnce());
    f.send(closedCommand("parallel"),resolved("main","p",8));
    expect(f.hostApproval.mock.calls[0]![1].signal.aborted).toBe(false);
    f.send(resolved("main","p",7),approve("main","p",9));
    await vi.waitFor(()=>expect(f.hostApproval).toHaveBeenCalledTimes(2));
    f.send(resolved("main","p",9),parentEnd);
    await finishChildren(f);
    expect(f.reply).not.toHaveBeenCalled();
  }finally{f.controller.abort();await f.result;}
});
it("drops a duplicate request after answering without losing a new approval on the same item",async()=>{
  const ask=approve("main","p");
  const f=run([ask]);
  try{
    await f.started;
    await vi.waitFor(()=>expect(f.reply).toHaveBeenCalledOnce());
    f.send(ask,approve("main","p",8));
    await vi.waitFor(()=>expect(f.reply.mock.calls.some(([id])=>id===8)).toBe(true));
    f.send(parentEnd);
    await finishChildren(f);
    expect(f.reply.mock.calls.map(([id])=>id)).toEqual([7,8]);
    expect(f.hostApproval).toHaveBeenCalledTimes(2);
  }finally{f.controller.abort();await f.result;}
});

it.each(["stale-turn","sibling","missing-turn","replay"])("does not retire a command on a %s completion",async mode=>{
  const f=run([spawn(),turn(),approve("main","p")],{hold:true});
  try{
    await f.started;
    await vi.waitFor(()=>expect(f.hostApproval).toHaveBeenCalledOnce());
    const same=closedCommand();
    const end=mode==="sibling"?closedCommand("tool","child","h"):
      mode==="stale-turn"?closedCommand("tool","main","older"):
      mode==="missing-turn"?{...same,params:{...same.params,turnId:undefined}}:
      {...same,params:{...same.params,_meta:{isReplay:true}}};
    f.send(end);
    const signal=f.hostApproval.mock.calls[0]![1].signal;
    expect(signal.aborted).toBe(false);
    f.send(closedCommand());
    expect(signal.aborted).toBe(true);
    f.send(turn("child","h","completed"),parentEnd);
    await finishChildren(f);
    expect(f.reply).not.toHaveBeenCalled();
  }finally{f.controller.abort();await f.result;}
});
it("keeps an MCP form active behind another call with rewritten input until its own resolution",async()=>{
  let signal:AbortSignal|undefined;
  const form={method:"mcpServer/elicitation/request",id:4,params:{
    threadId:"main",turnId:"p",mode:"form",serverName:"Docs",message:"Choose",
    requestedSchema:{type:"object",properties:{region:{type:"string",enum:["us","eu"]}},required:["region"]},
  }};
  const f=run([form],{ask:async(_,__,cancel)=>{
    signal=cancel;
    await new Promise<void>(done=>cancel!.addEventListener("abort",()=>done(),{once:true}));
    return null;
  }});
  try{
    await f.started;
    await vi.waitFor(()=>expect(signal).toBeDefined());
    f.send({...item("mcpToolCall",{id:"other",server:"Docs",tool:"choose",arguments:{region:"eu"},status:"completed"}),method:"item/completed"},
      resolved("main","p","4"),answer("main","p","progress"));
    await vi.waitFor(()=>expect(f.events.some(e=>e.type==="text-delta")).toBe(true));
    expect(signal?.aborted).toBe(false);
    f.send(resolved("main","p",4),parentEnd);
    await finishChildren(f);
    expect(signal?.aborted).toBe(true);
    expect(f.reply).not.toHaveBeenCalled();
  }finally{f.controller.abort();await f.result;}
});

for (const [thread, active] of [["main", "p"], ["child", "h"]] as const) {
  const setup = thread === "main" ? [] : [spawn(), turn()];
  const finish = thread === "main" ? [parentEnd] : [turn("child", "h", "completed"), parentEnd];
  it.each([
    ["old snake case", { turn_id: "past" }],
    ["nested old turn", { turn: { id: "past" } }],
    ["disagreeing names", { turn_id: "past", turnId: active }],
    ["disagreeing nested", { turnId: active, turn: { id: "past" } }],
    ["malformed alias", { turn_id: 8, turnId: active }],
  ] as const)("isolates " + thread + " output and approvals from %s", async (_, ids) => {
    const stale = (m: RpcMessage) => ({
      ...m, params: { ...m.params, thread_id: thread, threadId: undefined, turnId: undefined, ...ids },
    });
    const f = run([...setup, stale(answer(thread, active, "stale text")), stale(approve(thread))]);
    await f.started;
    await vi.waitFor(() => expect(f.reject.mock.calls.length + f.reply.mock.calls.length).toBe(1));
    f.send(answer(thread, active, "current answer"), ...finish);
    expect(await f.result).toBe("ok");
    expect(f.hostApproval).not.toHaveBeenCalled();
    expect(f.reject).toHaveBeenCalledOnce();
    expect(JSON.stringify(f.events)).not.toContain("stale text");
    expect(JSON.stringify(f.events)).toContain("current answer");
  });

  it("ignores a conflicting " + thread + " completion before the real output", async () => {
    const end = turn(thread, active, "completed");
    const f = run([...setup, { ...end, params: { ...end.params, turn_id: "past" } }]);
    await f.started;
    f.send(answer(thread, active, "current answer"), ...finish);
    expect(await f.result).toBe("ok");
    expect(JSON.stringify(f.events)).toContain("current answer");
  });

  it("keeps a " + thread + " approval when an older turn withdraws the same request id", async () => {
    const f = run([...setup, approve(thread, active), {
      method: "serverRequest/resolved", params: { thread_id: thread, turn_id: "past", requestId: 7 },
    }, { method: "item/agentMessage/delta", params: { threadId: "main", turnId: "p", delta: "barrier" } }]);
    await f.started;
    await vi.waitFor(() => expect(JSON.stringify(f.events)).toContain("barrier"));
    f.send(...finish);
    expect(await f.result).toBe("ok");
    expect(f.reply).toHaveBeenCalledWith(7, { decision: "accept" });
  });

  it("accepts consistent aliases on " + thread + " live output", async () => {
    const current = answer(thread, active, "valid answer");
    const f = run(setup);
    await f.started;
    f.send({ ...current, params: { ...current.params, turn_id: active, thread_id: thread, turn: { id: active } } }, ...finish);
    expect(await f.result).toBe("ok");
    expect(JSON.stringify(f.events)).toContain("valid answer");
  });
}

it.each(["earlier", "repeated", "identical", "rewritten", "mcp", "child"] as const)(
  "keeps a live question and only its own outstanding approval through parallel %s completions", async variant => {
    const child = variant === "child";
    const thread = child ? "child" : "main";
    const turnId = child ? "h" : "p";
    const input = question(thread, turnId);
    input.params.questions[0]!.question = "SQLite or Postgres?";
    const command = variant === "rewritten" ? "proxy publish" : "publish";
    const first = variant === "mcp"
      ? mcpAction({ itemId: "first", message: "Publish the chosen file?" })
      : { ...approve(thread, turnId), params: { threadId: thread, turnId, command, itemId: "first" } };
    const other = {
      ...approve(thread, turnId, 8),
      params: { threadId: thread, turnId, command: variant === "earlier" ? "lint" : "publish", itemId: "second" },
    };
    const end = (id: string) => variant === "mcp"
      ? { method: "item/completed", params: { threadId: thread, turnId,
          item: { id, type: "mcpToolCall", server: "docs", tool: "publish", arguments: { file: { file_id: "replaced" } } } } }
      : { method: "item/completed", params: { threadId: thread, turnId,
          item: { id, type: "commandExecution", command, status: "completed", exitCode: 0 } } };
    const cards: { title: string; signal: AbortSignal }[] = [];
    const f = run([...(child ? [spawn(), turn()] : []), input, first], {
      hold: true,
      async ask(_, questions, signal) {
        cards.push({ title: questions[0]!.question, signal: signal! });
        await new Promise<void>(done => signal!.addEventListener("abort", () => done(), { once: true }));
        return null;
      },
    });
    try {
      await f.started;
      await vi.waitFor(() => expect(f.hostApproval).toHaveBeenCalledOnce());
      const [prompt, { signal }] = f.hostApproval.mock.calls[0]!;
      expect(prompt).toMatchObject(variant === "mcp"
        ? { serverName: "docs", message: "Publish the chosen file?" }
        : { itemId: "first", command });
      expect(cards.map(c => c.title)).toEqual(["SQLite or Postgres?"]);
      if (variant === "repeated") f.send(first, first, { ...first, id: 9 });
      if (variant === "earlier") f.send(other);
      f.send(end("second"), resolved(thread, turnId, 8), resolved(thread, turnId, "7"));
      expect(signal.aborted).toBe(false);
      expect(cards[0]!.signal.aborted).toBe(false);
      f.send(end("first"));
      expect(signal.aborted).toBe(true);
      expect(cards[0]!.signal.aborted).toBe(false);
      f.send(resolved(thread, turnId, 0), first, input);
      expect(cards[0]!.signal.aborted).toBe(true);
      if (child) f.send(turn(thread, turnId, "completed"));
      f.send(parentEnd);
      await finishChildren(f);
      expect(f.hostApproval).toHaveBeenCalledOnce();
      expect(cards).toHaveLength(1);
      expect(f.reply).not.toHaveBeenCalled();
    } finally {
      f.controller.abort();
      await f.result;
    }
  },
);

it.each(["interrupted", "completed"] as const)(
  "never reopens a withdrawn question after the child was %s and started a new turn", async status => {
    const titles: string[] = [];
    const controllers: AbortSignal[] = [];
    const unanswered = question("child", "h", 43);
    const next = question("child", "new", 44);
    next.params.questions[0]!.question = "New question";
    const f = run([spawn(), turn(), unanswered], {
      async ask(_, questions, signal) {
        titles.push(questions[0]!.question);
        controllers.push(signal!);
        await new Promise<void>(done => signal!.addEventListener("abort", () => done(), { once: true }));
        return { kind: "answers", answers: [{ questionId: "q1", optionIds: ["o1"] }] };
      },
    });
    try {
      await f.started;
      await vi.waitFor(() => expect(titles).toEqual(["Where?"]));
      f.send(status === "interrupted" ? retired : turn("child", "h", status));
      expect(controllers[0]?.aborted).toBe(true);
      f.send(unanswered, turn("child", "new"), unanswered, next);
      await vi.waitFor(() => expect(titles).toEqual(["Where?", "New question"]));
      f.send(resolved("child", "h", 44));
      expect(controllers[1]?.aborted).toBe(false);
      f.send(turn("child", "new", "completed"), parentEnd);
      await finishChildren(f);
      expect(controllers.every(controller => controller.aborted)).toBe(true);
      expect(f.reply).not.toHaveBeenCalled();
    } finally {
      f.controller.abort();
      await f.result;
    }
  },
);

it.each(["replayed", "queued", "follow-up", "late-interrupt", "copied-history"] as const)(
  "projects only live child turns through interruption and %s notifications", async mode => {
    const replay = (message: RpcMessage) => ({
      ...message, params: { ...message.params, _meta: { isReplay: true } },
    });
    const f = run();
    const live = () => {
      const latest = new Map(helperRows(f).map(row => [row.id, row]));
      return [...latest.values()].filter(row => row.status === "running");
    };
    const checkpoint = async (marker: string) => {
      f.send({ method: "thread/name/updated", params: { threadId: "main", threadName: marker } });
      await vi.waitFor(() => expect(f.events).toContainEqual({ type: "session-title", title: marker }), { interval: 10 });
    };
    try {
      await f.started;
      if (mode === "replayed") {
        f.send(...[spawn(), turn(), retired, interacted].map(replay));
        await checkpoint("after page");
        expect(helperRows(f)).toHaveLength(0);
      } else {
        f.send(spawn(), turn());
        if (mode === "copied-history") {
          f.send(replay(turn("child", "p", "interrupted")), replay(retired), turn("child", "p", "interrupted"));
        }
        await checkpoint("before interrupt");
        expect(live()).toHaveLength(1);
        const first = live()[0]!.id;
        if (mode === "late-interrupt") {
          f.send({ ...retired, method: "item/started" }, turn("child", "h", "interrupted"));
        } else f.send(retired);
        await checkpoint("after interrupt");
        expect(live()).toEqual([]);
        expect(helperRows(f).at(-1)).toMatchObject({ id: first, status: "failed" });
        f.send(interacted, replay(turn()), replay(answer()));
        await checkpoint("queued");
        expect(live()).toEqual([]);
        if (mode === "follow-up" || mode === "late-interrupt") {
          f.send(turn("child", "next"), retired, turn("child", "h", "interrupted"));
          await checkpoint("new turn");
          expect(live()).toHaveLength(1);
          expect(live()[0]!.id).not.toBe(first);
          f.send(answer("child", "next", "second result"), turn("child", "next", "completed"));
          await checkpoint("new result");
          expect(live()).toEqual([]);
          expect(helperRows(f).at(-1)).toMatchObject({ status: "completed", output: "second result" });
        }
      }
      f.send(parentEnd);
      await finishChildren(f);
      expect(f.calls).not.toContain("thread/read");
      expect(f.interrupts).toEqual([]);
    } finally {
      f.controller.abort();
      await f.result;
    }
  },
);

it.each(["command", "network", "stdin", "child", "auto"] as const)(
  "relays a waiting Codex question together with only the live %s approval", async mode => {
    const input = question("main","p",51);
    input.params.questions[0]!.question = "SQLite or Postgres?";
    const child = mode === "child";
    const automatic = mode === "auto";
    const yielded = mode === "network" || mode === "stdin";
    const request = approve(child ? "child" : "main", child ? "h" : "p", 9);
    request.params.command = mode === "network" ? "pnpm dev" : child ? "publish" : "build";
    if (mode === "network") Object.assign(request.params, {
      networkApprovalContext: { host:"example.invalid", protocol:"https" },
    });
    if (mode === "stdin") Object.assign(request.params, { kind:"writeStdin", approvalId:"callback" });
    const review = (phase: string) => ({
      method:"item/autoApprovalReview/" + phase, params:{threadId:"main",turnId:"p",itemId:"tool"},
    });
    let pending: AbortSignal | undefined;
    const titles: string[] = [];
    const f = run([
      ...(child ? [spawn(),turn()] : []), input, ...(yielded ? [closedCommand()] : []),
      automatic ? review("started") : request,
    ], {
      hold:true,
      async ask(_, questions, signal) {
        titles.push(questions[0]!.question);
        pending = signal;
        await new Promise<void>(resolve => signal!.addEventListener("abort", () => resolve(), {once:true}));
        return null;
      },
    });
    try {
      await f.started;
      await vi.waitFor(() => expect(pending).toBeDefined());
      if (!automatic) await vi.waitFor(() => expect(f.hostApproval).toHaveBeenCalledOnce());
      const approval = f.hostApproval.mock.calls[0];
      const patch = item("fileChange", { id:"edit", changes:[] });
      f.send(patch, {...patch,method:"item/completed"}, closedCommand("lint"));
      if (automatic) {
        f.send({method:"thread/name/updated", params:{threadId:"main",threadName:"still live"}});
        await vi.waitFor(() => expect(f.events).toContainEqual({type:"session-title",title:"still live"}));
        f.send(review("completed"));
        expect(f.hostApproval).not.toHaveBeenCalled();
      } else {
        expect(approval![0]).toMatchObject({command:request.params.command});
        expect(approval![1].signal.aborted).toBe(false);
      }
      expect(titles).toEqual(["SQLite or Postgres?"]);
      expect(pending?.aborted).toBe(false);
      if (child) {
        f.send(parentEnd);
        expect(pending?.aborted).toBe(true);
        expect(approval![1].signal.aborted).toBe(false);
        f.send(closedCommand("tool","child","h"), turn("child","h","completed"));
      } else {
        if (!automatic) {
          if (yielded) f.send(resolved("main","p",9));
          else f.send(closedCommand());
          expect(approval![1].signal.aborted).toBe(true);
        }
        expect(pending?.aborted).toBe(false);
        f.send(parentEnd);
      }
      await finishChildren(f);
      expect(approval?.[1].signal.aborted ?? automatic).toBe(true);
      expect(pending?.aborted).toBe(true);
      expect(f.reply).not.toHaveBeenCalled();
      expect(f.events.filter(event => event.type === "completed")).toHaveLength(1);
      expect(f.events.at(-1)?.type).toBe("completed");
      expect(f.saved.at(-1)?.lastTurnId).toBe("p");
    } finally { f.controller.abort(); await f.result; }
  },
);

it.each(["next", "expired"] as const)(
  "requires a live turn after a delayed child interaction (%s)", async mode => {
    vi.useFakeTimers({toFake:["Date"]});
    const at = 1_700_000_000_000;
    vi.setSystemTime(at);
    const f = run();
    const snapshot = async (title: string) => {
      f.send({method:"thread/name/updated",params:{threadId:"main",threadName:title}});
      await vi.waitFor(()=>expect(f.events).toContainEqual({type:"session-title",title}), {interval:10});
      return [...new Map(helperRows(f).map(row=>[row.id,row])).values()].filter(row=>row.status==="running");
    };
    try {
      await f.started;
      f.send(spawn(),turn(),retired);
      expect(await snapshot("retired")).toEqual([]);
      vi.setSystemTime(at + 60_000);
      f.send(interacted);
      expect(await snapshot("queued")).toEqual([]);
      if (mode === "expired") {
        vi.setSystemTime(at + 65_000);
        const old = turn("child","unobserved");
        f.send({...old,params:{...old.params,_meta:{isReplay:true}}},answer("child","unobserved","stale"));
        expect(await snapshot("expired")).toEqual([]);
        expect(f.calls).not.toContain("thread/read");
        f.send(childActivity("interacted","later"));
      }
      vi.setSystemTime(at + (mode === "next" ? 61_000 : 66_000));
      f.send(turn("child","live"));
      const active = await snapshot("reactivated");
      expect(active).toHaveLength(1);
      f.send(answer("child","live","new result"),turn("child","live","completed"),parentEnd);
      await finishChildren(f);
      expect(helperRows(f).at(-1)).toMatchObject({id:active[0]!.id,status:"completed",output:"new result"});
      expect(JSON.stringify(f.events)).not.toContain("stale");
      expect(f.calls).not.toContain("thread/read");
    } finally { vi.useRealTimers(); f.controller.abort(); await f.result; }
  },
);

it.each(["unlisted", "inactive history"] as const)(
  "stops the active root even with no targetable children (%s)", async reason => {
    const f=run(reason==="unlisted" ? [spawn()] : [], {history: reason==="unlisted" ? 0 : 10});
    try {
      await f.started;
      f.controller.abort();
      await f.result;
      expect(f.interrupts).toEqual([{threadId:"main",turnId:"p"}]);
      expect(helperRows(f)).toEqual([]);
      expect(f.events.some(row=>row.type==="completed")).toBe(false);
    } finally { f.controller.abort(); await f.result; }
  },
);
