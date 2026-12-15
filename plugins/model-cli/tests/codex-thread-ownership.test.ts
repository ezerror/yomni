import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { CodexAdapter } from "../src/adapters/codex-adapter";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";
import { CodexRuntime } from "../src/protocols/codex-runtime";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "codex-ownership-"));
  vi.stubEnv("CODEX_HOME", join(root, "native"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

class Server implements AgentRpc {
  calls: string[] = [];
  emit: (message: RpcMessage) => void = () => {};
  closing = gate();
  exited = gate();
  thread = "native";
  beforeStartReply?: () => void;
  async request<T>(method: string, params?: any): Promise<T> {
    this.calls.push(method);
    if (method === "thread/resume" || method === "thread/start") {
      this.thread = params.threadId ?? this.thread;
      this.emit({ method:"item/agentMessage/delta", params:{threadId:this.thread,delta:"early"} });
      await new Promise(resolve => setImmediate(resolve));
      return {thread:{id:this.thread}} as T;
    }
    if (method === "turn/start") {
      this.beforeStartReply?.();
      return { turn: { id:"turn" } } as T;
    }
    return {} as T;
  }
  finish() {
    this.emit({method:"turn/completed",params:{threadId:this.thread,turn:{id:"turn",status:"completed"}}});
  }
  notify() {}
  reply = vi.fn();
  reject = vi.fn();
  subscribe(listener: (message: RpcMessage) => void) {
    this.emit = listener;
    return () => { this.emit = () => {}; };
  }
  close() { this.closing.release(); }
  waitForExit() { return this.exited.promise; }
}

function approvalRun() {
  const rpc = new Server();
  rpc.exited.release();
  const controller=new AbortController();
  const decision=gate();
  const approve=vi.fn(async (_:unknown,context:{signal:AbortSignal})=>{ await decision.promise; return true; });
  const runtime=new CodexRuntime({
    connect:async()=>rpc,load:async()=>undefined,save:async()=>{},approve,
  },{profileId:"local",model:"m",reasoningEffort:"none"});
  const done=(async()=>{
    for await(const _ of runtime.run({
      sessionId:"chat" as ModelRequest["sessionId"],runId:"run" as ModelRequest["runId"],
      signal:controller.signal,tools:[],messages:[{role:"user",id:"one",content:"test",createdAt:""}],
    })) { /* consume */ }
  })();
  const ask=(params:object={},id:number|string=7)=>rpc.emit({id,method:"item/fileChange/requestApproval",
    params:{threadId:"native",turnId:"turn",itemId:"file",...params}});
  return {rpc,controller,approve,decision,ask,done};
}

it.each([{threadId:undefined},{threadId:"other"},{turnId:"previous"}])("explicitly refuses an unowned approval %j",async params=>{
  const f=approvalRun();
  await vi.waitFor(()=>expect(f.rpc.calls).toContain("turn/start"));
  f.ask(params);
  f.decision.release();
  f.rpc.finish();
  await f.done;
  expect(f.rpc.reject).toHaveBeenCalledWith(7,expect.any(String));
  expect(f.approve).not.toHaveBeenCalled();
  expect(f.rpc.reply).not.toHaveBeenCalled();
});

it.each(["stop","withdraw","complete","disconnect"])("never grants a late approval after %s",async reason=>{
  const f=approvalRun();
  await vi.waitFor(()=>expect(f.rpc.calls).toContain("turn/start"));
  f.ask();
  await vi.waitFor(()=>expect(f.approve).toHaveBeenCalledOnce());
  const signal=f.approve.mock.calls[0]![1].signal;
  const outcome=f.done.then(()=>"ok",()=> "failed");
  if(reason==="stop") {
    f.controller.abort();
    f.ask({},8);
  } else if(reason==="withdraw") {
    f.rpc.emit({method:"serverRequest/resolved",params:{threadId:"native",requestId:7}});
  } else if(reason==="disconnect") f.rpc.emit({method:"connection/closed",params:{message:"lost"}});
  else f.rpc.finish();
  const withdrawn=signal.aborted;
  f.decision.release();
  if(reason==="withdraw") f.rpc.finish();
  expect(await outcome).toBe(["stop","disconnect"].includes(reason)?"failed":"ok");
  expect(withdrawn).toBe(true);
  expect(f.rpc.reply).not.toHaveBeenCalled();
  if(reason==="stop") expect(f.rpc.reject.mock.calls.map(row=>row[0])).toEqual([7,8]);
  if(reason==="withdraw") expect(f.rpc.reject).not.toHaveBeenCalled();
});

it("deduplicates a concurrent approval and distinguishes numeric and string request ids",async()=>{
  const f=approvalRun();
  await vi.waitFor(()=>expect(f.rpc.calls).toContain("turn/start"));
  f.ask(); f.ask(); f.ask({itemId:"second"},"7");
  await vi.waitFor(()=>expect(f.approve).toHaveBeenCalledOnce());
  f.rpc.emit({method:"serverRequest/resolved",params:{threadId:"other",requestId:7}});
  expect(f.approve.mock.calls[0]![1].signal.aborted).toBe(false);
  f.decision.release();
  await vi.waitFor(()=>expect(f.rpc.reply.mock.calls.length).toBeGreaterThanOrEqual(2));
  f.rpc.finish();
  await f.done;
  expect(f.approve).toHaveBeenCalledTimes(2);
  expect(f.rpc.reply.mock.calls).toEqual([[7,{decision:"accept"}],["7",{decision:"accept"}]]);
});

it("drops a withdrawn approval before it can reach the host, even behind an earlier question",async()=>{
  const f=approvalRun();
  await vi.waitFor(()=>expect(f.rpc.calls).toContain("turn/start"));
  f.ask(); f.ask({itemId:"other"},8);
  await vi.waitFor(()=>expect(f.approve).toHaveBeenCalledOnce());
  f.rpc.emit({method:"serverRequest/resolved",params:{threadId:"native",requestId:8}});
  f.decision.release();
  await vi.waitFor(()=>expect(f.rpc.reply).toHaveBeenCalledOnce());
  f.rpc.finish();
  await f.done;
  expect(f.rpc.reject).not.toHaveBeenCalled();
  expect(f.approve).toHaveBeenCalledOnce();
  expect(f.rpc.reply).toHaveBeenCalledWith(7,{decision:"accept"});
});

it("completes even if the host never answers a closed approval",async()=>{
  const f=approvalRun();
  await vi.waitFor(()=>expect(f.rpc.calls).toContain("turn/start"));
  f.ask();
  await vi.waitFor(()=>expect(f.approve).toHaveBeenCalledOnce());
  f.rpc.finish();
  await f.done;
  expect(f.rpc.reply).not.toHaveBeenCalled();
  expect(f.approve.mock.calls[0]![1].signal.aborted).toBe(true);
});

it.each(["foreign","resolved","completed"])("checks an approval that arrived before turn/start replied (%s)",async scenario=>{
  const f=approvalRun();
  f.rpc.beforeStartReply=()=>{
    f.ask({turnId:scenario==="foreign"?"other":"turn"});
    if(scenario==="resolved")
      f.rpc.emit({method:"serverRequest/resolved",params:{threadId:"native",requestId:7}});
    if(scenario==="completed") f.rpc.finish();
  };
  if(scenario!=="completed") {
    await vi.waitFor(()=>expect(f.rpc.calls).toContain("turn/start"));
    f.rpc.finish();
  }
  await f.done;
  expect(f.approve).not.toHaveBeenCalled();
  expect(f.rpc.reply).not.toHaveBeenCalled();
  expect(f.rpc.reject).toHaveBeenCalledTimes(scenario==="foreign"?1:0);
});

async function setup() {
  const store = new ConnectionStore(root);
  const servers: Server[] = [];
  const secondOpen=gate();
  const adapter = new CodexAdapter(root,async()=>{},async()=>{
    const rpc=new Server();
    servers.push(rpc);
    if (servers.length===2) secondOpen.release();
    return rpc;
  });
  const service = new ConnectionService(store, async()=>{}, [adapter]);
  const profile = async (name:string, isolated=false) => (await store.save({
    name,adapterId:"codex",authentication:isolated?"isolated-cli":"cli",models:["m"],enabled:true,executable:"fixture",
  })).id;
  const first = await profile("first");
  const other = await profile("second");
  const isolated = await profile("isolated",true);
  const start=async (session:string,id:string,threadId?:string) => {
    const sessionId=session as ModelRequest["sessionId"];
    if(threadId) await store.saveConversationBinding(id,session,"p",{
      threadId, lastMessageId:"one",requireSameThread:true,
    });
    const runtime=await service.runtime(id,{projectId:"p",sessionId,content:"send",
      selection:{profileId:id,model:"m",reasoningEffort:"none"}});
    const events=[];
    for await(const event of runtime.run({sessionId,runId:session as ModelRequest["runId"],
      tools:[],signal:AbortSignal.timeout(3500),
      messages:(threadId?["one","two"]:["one"]).map(id=>({role:"user",id,createdAt:"",content:id}))}))
      events.push(event);
    return events;
  };
  async function server(index:number) {
    await vi.waitFor(()=>expect(servers[index]?.calls).toContain("turn/start"));
    return servers[index]!;
  }
  return {start,first,other,isolated,servers,server,store,secondOpen,service};
}

it.each([false,true])("does not let a second chat resume an owned thread until process cleanup (resumed %s)",async resumed=>{
  const f=await setup();
  const one=f.start("first",f.first,resumed?"native":undefined);
  const rpc=await f.server(0);
  try {
    for (const stage of ["active","closing"]) {
      if(stage==="closing") { rpc.finish(); await rpc.closing.promise; }
      const conflict=f.start("second",f.other,"native");
      const outcome=await Promise.race([
        conflict.then(()=>"unexpected success",error=>(error as Error).message),
        f.secondOpen.promise.then(()=>"another server was opened"),
      ]);
      expect(outcome).toMatch(/active Codex turn|TERMINAL_BUSY/);
      expect(f.servers).toHaveLength(1);
      expect(await f.store.loadConversationBinding(f.other,"second","p")).not.toHaveProperty("pending");
    }
  } finally {
    for (const server of f.servers) { server.finish(); server.exited.release(); }
    expect(await one).toContainEqual({type:"text-delta",text:"early"});
  }
  const retry=f.start("second",f.other,"native");
  const next=await f.server(1);
  next.finish();
  next.exited.release();
  expect((await retry).at(-1)).toMatchObject({type:"completed"});
});

it("releases the thread after an unexpected process exit without confirming its pending input",async()=>{
  const f=await setup();
  const run=f.start("one",f.first,"native");
  const a=await f.server(0);
  const failed=expect(run).rejects.toThrow("lost transport");
  a.emit({method:"connection/closed",params:{message:"lost transport"}});
  a.exited.release();
  await failed;
  expect(await f.store.loadConversationBinding(f.first,"one","p")).toMatchObject({pending:true,pendingTurnId:"turn"});
  const lease=f.service.codexThreads.open(process.env.CODEX_HOME!);
  expect(()=>lease.claim("native")).not.toThrow();
  lease.close();
});

it.each(["different thread","different home"])("allows independent Codex writers with a %s",async scenario=>{
  const f=await setup();
  const first=f.start("one",f.first,"native");
  const a=await f.server(0);
  const second=f.start("two",scenario==="different home"?f.isolated:f.other,scenario==="different home"?"native":"other");
  const b=await f.server(1);
  expect(a).not.toBe(b);
  b.finish(); b.exited.release();
  expect((await second).at(-1)).toMatchObject({type:"completed"});
  a.finish(); a.exited.release();
  expect((await first).at(-1)).toMatchObject({type:"completed"});
});
