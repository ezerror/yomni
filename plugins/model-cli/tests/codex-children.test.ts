import { expect, it, vi } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";
import { CodexRuntime } from "../src/protocols/codex-runtime";
import { CodexThreadOwners } from "../src/codex-thread-ownership";
import { systemCodexHome } from "../src/native-session-home";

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

function run(early:RpcMessage[]=[],options:{hold?:boolean;history?:number;decline?:boolean;locked?:boolean}={}) {
  const controller = new AbortController();
  const saved: ThreadBinding[] = [];
  const events: AgentEvent[] = [];
  const interrupts: object[] = [];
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
    connect:async()=>rpc,approve:hostApproval,ask,codexThreads:owners,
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
    hostApproval,ask,reply,reject,owners};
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
  f.send(turn("old1","old"),spawn(),turn(),turn(),spawn("done"),turn("done","done"),turn("done","done","completed"));
  f.controller.abort();
  f.send(spawn("late"),turn("late","late"),approve("late","late"));
  expect(await f.result).not.toBe("ok");
  expect(f.interrupts).toHaveLength(3);
  expect(f.interrupts).toEqual(expect.arrayContaining([
    {threadId:"main",turnId:"p"},{threadId:"child",turnId:"h"},{threadId:"late",turnId:"late"},
  ]));
  expect(f.saved.at(-1)?.pending).toBe(true);
  expect(f.hostApproval).not.toHaveBeenCalled();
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
