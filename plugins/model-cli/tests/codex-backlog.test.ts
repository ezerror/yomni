import { expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { CodexRuntime } from "../src/protocols/codex-runtime";
import { StdioRpc, type AgentRpc, type RpcMessage } from "../src/transport/stdio-rpc";

const delta = (text:string) => ({method:"item/agentMessage/delta",params:{threadId:"main",turnId:"p",delta:text}});
const end = {method:"turn/completed",params:{threadId:"main",turn:{id:"p",status:"completed"}}};

function chat(real?:AgentRpc, beforeStart?:()=>void) {
  const controller = new AbortController();
  const saved: ThreadBinding[] = [];
  let emit!: (m:RpcMessage)=>void;
  let paused = false;
  const pauseReading = vi.fn(()=>{ paused=true; });
  const resumeReading = vi.fn(()=>{ paused=false; });
  const interrupts:boolean[]=[];
  const rpc={
    pauseReading,resumeReading,
    subscribe(fn:(m:RpcMessage)=>void){emit=fn;return ()=>{};},close(){},reply:vi.fn(),reject:vi.fn(),notify(){},
    async request<T>(method:string):Promise<T>{
      if(method==="thread/start")return {thread:{id:"main"}} as T;
      if(method==="turn/start"){beforeStart?.();return {turn:{id:"p"}} as T;}
      if(method==="turn/interrupt")interrupts.push(paused);
      return {} as T;
    },
  };
  let ready!:()=>void;
  const started=new Promise<void>(resolve=>{ready=resolve;});
  const approve=vi.fn(async()=>new Promise<boolean>(()=>{}));
  const runtime=new CodexRuntime({
    connect:async()=>real??rpc,approve,load:async()=>undefined,
    save:async(_,b)=>{saved.push(b);if(b.pendingTurnId)ready();},
  },{profileId:"test",model:"m",reasoningEffort:"none"});
  const iterator=runtime.run({
    sessionId:"s" as ModelRequest["sessionId"],runId:"r" as ModelRequest["runId"],
    signal:controller.signal,tools:[],messages:[{id:"first",role:"user",content:"test",createdAt:""}],
  } as ModelRequest)[Symbol.asyncIterator]();
  const first=iterator.next();
  return {controller,started,first,iterator,saved,rpc,approve,interrupts,send:(m:RpcMessage)=>emit(m),paused:()=>paused};
}

async function drain(f:ReturnType<typeof chat>) {
  const text:string[]=[];
  for(let r=await f.first;!r.done;r=await f.iterator.next())
    if(r.value.type==="text-delta")text.push(r.value.text);
  return text;
}

it("holds a slow chat, lets another exit, then delivers every frame in order",async()=>{
  const a=chat(), b=chat();
  await Promise.all([a.started,b.started]);
  const chunks=Array.from({length:5000},(_,i)=>i+"🌲");
  for (const text of chunks) a.send(delta(text));
  await a.first;
  const held=a.paused();
  b.send(delta("fast"));
  b.send(end);
  expect(await drain(b)).toEqual(["fast"]);
  expect(b.rpc.pauseReading).not.toHaveBeenCalled();
  a.send(end);
  expect(await drain(a)).toEqual(chunks);
  expect(held).toBe(true);
  expect(a.rpc.resumeReading).toHaveBeenCalledOnce();
  expect(a.saved.at(-1)?.lastTurnId).toBe("p");
});

it("resumes a byte-heavy pipe before interrupting and never confirms a partial result",async()=>{
  const f=chat();
  await f.started;
  f.send(delta("first"));
  await f.first;
  const chunk=delta("中".repeat(400_000));
  for(let i=0;i<30;i++)f.send(chunk);
  const held=f.paused();
  f.controller.abort();
  await expect(f.iterator.next()).rejects.toThrow();
  expect(f.interrupts).toEqual([false]);
  expect(f.saved.at(-1)?.pending).toBe(true);
  expect(held).toBe(true);
});

it("keeps the receipt readable even when a burst precedes turn/start",async()=>{
  let premature=false;
  const f=chat(undefined,()=>{
    for(let i=0;i<5000;i++)f.send(delta(String(i)));
    premature=f.paused();
  });
  await f.started;
  const held=f.paused();
  f.send(end);
  expect(await drain(f)).toHaveLength(5000);
  expect(premature).toBe(false);
  expect(held).toBe(true);
});

it("keeps withdrawals readable while waiting for a human",async()=>{
  const f=chat();
  await f.started;
  f.send({method:"item/commandExecution/requestApproval",id:9,
    params:{threadId:"main",turnId:"p",itemId:"cmd",command:"test"}});
  await f.first;
  for(let i=0;i<5000;i++)f.send(delta("x"));
  const held=f.paused();
  const result=drain(f);
  await vi.waitFor(()=>expect(f.approve).toHaveBeenCalledOnce());
  const during=f.paused();
  f.send({method:"serverRequest/resolved",params:{threadId:"main",turnId:"p",requestId:9}});
  f.send(end);
  expect(await result).toHaveLength(5000);
  expect(f.rpc.reply).not.toHaveBeenCalled();
  expect(during).toBe(false);
  expect(held).toBe(true);
});

it("leaves the turn pending if an unthrottled source ignores the hard limit",async()=>{
  const f=chat();
  await f.started;
  f.send(delta("start"));
  await f.first;
  const tiny=delta("x");
  for(let i=0;i<=65536;i++)f.send(tiny);
  f.send(end);
  await expect(f.iterator.next()).rejects.toThrow(/backlog/);
  expect(f.saved.at(-1)?.pending).toBe(true);
});

const floodFixture = `
    const lines = require("node:readline").createInterface({input:process.stdin});
    function send(value){ process.stdout.write(JSON.stringify(value)+"\\n"); }
    lines.on("line",line=>{
      const {id,method}=JSON.parse(line);
      if(method==="thread/start")send({id,result:{thread:{id:"main"}}});
      else if(method==="turn/start"){
        send({id,result:{turn:{id:"p"}}});
        for(let i=0;i<12000;i++)
          send({method:"item/agentMessage/delta",params:{threadId:"main",turnId:"p",delta:process.argv[1]+i+"中文🌲"}});
        send({method:"turn/completed",params:{threadId:"main",turn:{id:"p",status:"completed"}}});
      }else if(id!==undefined)send({id,result:{}});
    });
  `;

function floodedPipe(prefix: string) {
  const wire = new StdioRpc(process.execPath, ["-e", floodFixture, prefix], false);
  const pause = vi.spyOn(wire, "pauseReading"), resume = vi.spyOn(wire, "resumeReading");
  const request = vi.spyOn(wire, "request");
  let count = 0;
  wire.subscribe(message => { if (message.method === "item/agentMessage/delta") count++; });
  const client = chat(wire);
  async function held() {
    await client.first;
    await vi.waitFor(() => expect(pause).toHaveBeenCalled(), { timeout: 5000 });
    expect(count).toBeLessThan(12000);
  }
  async function verify() {
    const output = await drain(client);
    expect(output).toEqual(Array.from({ length: 12000 }, (_, i) => prefix + i + "中文🌲"));
    expect(resume.mock.calls.length).toBe(pause.mock.calls.length);
    expect(client.saved.at(-1)?.lastTurnId).toBe("p");
  }
  async function dispose() {
    client.controller.abort();
    wire.close();
    await client.iterator.return?.();
    await wire.processClosed;
  }
  return { client, wire, held, verify, dispose, request, resume, count: () => count };
}

it("throttles a real stdio pipe without loss, duplicates or reordering", async () => {
  const f = floodedPipe("single:");
  try {
    await f.held();
    await f.verify();
  } finally { await f.dispose(); }
}, 15000);

it.each(["drain", "stop", "return"])(
  "isolates two fully paused real pipes during %s before draining the remaining 12000 records", async kind => {
    const first = floodedPipe("A:"), second = floodedPipe("B:");
    try {
      await Promise.all([first.held(), second.held()]);
      const count = first.count();
      expect(count).toBeGreaterThanOrEqual(4096);
      if (kind === "drain") {
        await second.verify();
      } else {
        if (kind === "stop") {
          second.client.controller.abort();
          await expect(second.client.iterator.next()).rejects.toThrow();
        } else await second.client.iterator.return!();
        expect(second.client.saved.at(-1)).toMatchObject({ pending: true, pendingTurnId: "p" });
        const interrupts = second.request.mock.calls.filter(([method]) => method === "turn/interrupt");
        expect(interrupts).toEqual([["turn/interrupt", { threadId: "main", turnId: "p" }, 1500]]);
      }
      await second.wire.processClosed;
      expect(first.count()).toBe(count);
      expect(first.resume).not.toHaveBeenCalled();
      expect(first.client.saved.at(-1)?.pending).toBe(true);
      expect(first.request.mock.calls.some(([method]) => method === "turn/interrupt")).toBe(false);
      await first.verify();
      await first.wire.processClosed;
    } finally { await Promise.all([first.dispose(), second.dispose()]); }
  }, 20000,
);

function privatePipe(mode: string) {
  const fixture = `
    const mode = process.argv[1];
    const send = value => process.stdout.write(JSON.stringify(value) + "\\n");
    const text = (delta, params = {}) => send({method:"item/agentMessage/delta",
      params:{thread_id:"main", turn_id:"p", delta, ...params}});
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const {id, method} = JSON.parse(line);
      if (method === "thread/start") return send({id,result:{thread:{id:"main"}}});
      if (method !== "turn/start") return send({id,result:{}});
      if (mode === "early") send({method:"turn/started",params:{threadId:"main",turn:{id:"p"},turn_id:"other"}});
      if (mode === "timeout") return;
      send({id,result:{turn:{id:"p"}, ...(mode === "receipt" ? {turn_id:"other"} : {})}});
      if (mode === "crash") return process.exit(5);
      if (mode === "invalid") return process.stdout.write("bad frame\\n");
      if (mode === "mixed") {
        text("old", {turn_id:"stale"});
        text("foreign", {thread_id:"foreign"});
        text("ambiguous", {turnId:"p",turn_id:"stale"});
        send({method:"error", params:{threadId:"main",turn_id:"stale",error:{message:"old failure"}}});
      }
      text(mode);
      send({method:"turn/completed", params:{threadId:"main",turn:{id:"p",status:"completed"}}});
    });
  `;
  const rpc = new StdioRpc(process.execPath, ["-e", fixture, mode], false);
  const raw = rpc.request.bind(rpc);
  rpc.request = (method, params, timeout) => raw(method, params,
    method === "turn/start" && mode === "timeout" ? 200 : timeout);
  const client = chat(rpc);
  return { ...client, wire: rpc };
}

it.each(["mixed", "crash", "invalid", "timeout", "early", "receipt"])(
  "isolates %s on a private pipe from another chat reusing the same IDs", async mode => {
    const a = privatePipe(mode), b = privatePipe("other chat");
    try {
      const [left, right] = await Promise.allSettled([drain(a), drain(b)]);
      expect(right).toEqual({ status: "fulfilled", value: ["other chat"] });
      expect(b.saved.at(-1)).toMatchObject({ lastTurnId: "p" });
      if (mode === "mixed") {
        expect(left).toEqual({ status: "fulfilled", value: ["mixed"] });
        expect(a.saved.at(-1)).toMatchObject({ lastTurnId: "p" });
      } else {
        expect(left.status).toBe("rejected");
        expect(a.saved.at(-1)?.pending).toBe(true);
        if (mode === "crash" || mode === "timeout") {
          const fresh = privatePipe("fresh");
          try {
            expect(await drain(fresh)).toEqual(["fresh"]);
          } finally {
            fresh.wire.close();
            await fresh.wire.waitForExit();
          }
        }
        if (mode === "early" || mode === "receipt") {
          expect(a.saved.at(-1)?.pendingTurnId).toBeUndefined();
          expect(left.status === "rejected" && left.reason.message).toMatch(/confirm the turn start/);
        }
      }
    } finally {
      a.controller.abort();
      b.controller.abort();
      a.wire.close();
      b.wire.close();
      await Promise.all([a.wire.waitForExit(), b.wire.waitForExit()]);
    }
  });

it.each(["before receipt", "paused"])("limits a burst %s to the offending chat", async phase => {
  const row = delta("burst");
  const burst = () => { for (let i = 0; i <= 65536; i++) stalled.send(row); };
  const stalled = chat(undefined, () => { if (phase === "before receipt") burst(); });
  const other = chat();
  const failure = drain(stalled).catch(error => error.message);
  if (phase === "paused") {
    await stalled.started;
    burst();
    expect(stalled.paused()).toBe(true);
  }
  await other.started;
  other.send(delta("healthy"));
  other.send(end);
  expect(await drain(other)).toEqual(["healthy"]);
  expect(await failure).toMatch(/backlog/);
  expect(stalled.saved.at(-1)?.pending).toBe(true);
});

it("keeps another ongoing turn alive when stopping a busy chat", async () => {
  const a = chat(), b = chat();
  await Promise.all([a.started, b.started]);
  a.controller.abort();
  await expect(a.first).rejects.toThrow();
  expect(a.interrupts).toHaveLength(1);
  expect(b.interrupts).toEqual([]);
  expect(b.saved.at(-1)?.pending).toBe(true);
  b.send(delta("survived"));
  b.send(end);
  expect(await drain(b)).toEqual(["survived"]);
});

it("targets Stop once even when the turn start is behind a full paused queue", async () => {
  const f = chat();
  await f.started;
  f.send(delta("first"));
  await f.first;
  for (let i = 0; i < 4096; i++) f.send(delta(String(i)));
  expect(f.paused()).toBe(true);
  f.send({ method: "turn/started", params: { threadId: "main", turn: { id: "p" } } });
  f.controller.abort();
  await expect(f.iterator.next()).rejects.toThrow();
  expect(f.interrupts).toEqual([false]);
  expect(f.saved.at(-1)).toMatchObject({ pending: true, pendingTurnId: "p" });
});
