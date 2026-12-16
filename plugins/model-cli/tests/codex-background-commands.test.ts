import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DiagnosticEvent, ModelRequest } from "@yomni/contracts";
import { it, expect, vi } from "vitest";
import { StdioRpc, RpcRequestError, type AgentRpc } from "../src/transport/stdio-rpc";
import { CodexBackgroundCommands } from "../src/protocols/codex-background-commands";
import { CodexRuntime } from "../src/protocols/codex-runtime";

// A private pipe with one real child and a synthetic unrelated listing row.
// Neither a method success nor the root process' exit proves command cleanup.
const script = String.raw`
const mode = process.argv[1], log = process.argv[2];
const child = require("node:child_process").spawn(process.execPath, ["-e","setTimeout(()=>{},15000)"],
  { windowsHide:true, stdio:"ignore" });
const send = message => console.log(JSON.stringify(message));
const record = value => require("node:fs").appendFileSync(log, JSON.stringify(value) + "\n");
const frame = { threadId:"mine", turnId:"active" };
const command = { type:"commandExecution", id:"item", command:"private command", status:"inProgress" };
const own = { itemId:"item", processId:"owned-process", command:"private command", cwd:"private folder" };
const sibling = { ...own, itemId:"not-mine", processId:"foreign-process" };
let running = true;
require("node:readline").createInterface({ input:process.stdin }).on("line", line => {
  const {id,method,params:p} = JSON.parse(line);
  const answer = result => send({id,result});
  if (method === "check") return answer([process.pid,child.pid]);
  if (method === "thread/start") return answer({thread:{id:"mine"}});
  if (method === "turn/start") {
    send({method:"item/started",params:{...frame, item:command}});
    send({method:"item/started",params:{...frame,turnId:"previous",item:{...command,id:"not-mine"}}});
    send({method:"item/started",params:{...frame,threadId:"foreign",item:{...command,id:"not-mine"}}});
    send({method:"item/started",params:{...frame,_meta:{isReplay:true},item:{...command,id:"not-mine"}}});
    answer({turn:{id:"active"}});
    if(mode!=="cancel")
      send({method:"turn/completed",params:{threadId:"mine",turn:{id:"active",status:"completed"}}});
    return;
  }
  if(method==="turn/interrupt") {record({method});return answer({});}
  if(method.startsWith("thread/backgroundTerminals/")) {
    record({method:method.split("/").at(-1),...p});
    if (method.endsWith("/list")) {
      if(mode==="legacy") return send({id,error:{code:-32601,message:"private unsupported"}});
      if(mode==="malformed") return answer({data:[own,{itemId:"broken"}]});
      if(mode==="timeout") return;
      if(mode==="cyclic") return answer({data:[own],nextCursor:"repeated"});
      if(!p.cursor) return answer({data:[sibling],nextCursor:"page-two"});
      return answer({data: running ? [own,own] : [],nextCursor:null});
    }
    if (method.endsWith("/terminate") && mode!=="survives") {
      child.once("exit",()=>{running=false; record({method:"child-exit"});answer({terminated:false})});
      child.kill();
      return;
    }
  }
  answer({});
});
`;

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
async function exercise(mode: string) {
  const root = await mkdtemp(join(tmpdir(), "codex-background-"));
  const log = join(root, "events.jsonl");
  const rpc = new StdioRpc(process.execPath, ["-e", script, mode, log], false);
  const neighbor = new StdioRpc(process.execPath, ["-e", script, "sibling", join(root,"neighbor")], false);
  const controller = new AbortController();
  const diagnostics: DiagnosticEvent[] = [];
  try {
    const mine = await rpc.request<number[]>("check");
    const theirs = await neighbor.request<number[]>("check");
    const runtime = new CodexRuntime({
      connect: async () => rpc, load: async () => undefined, save: async () => {},
      approve: async () => false, diagnostic: event => diagnostics.push(event),
    }, { profileId:"local", model:"fixture", reasoningEffort:"none" });
    const events: string[] = [];
    const run = async () => {
      for await (const event of runtime.run({
        sessionId:"fixture" as ModelRequest["sessionId"], runId:"run" as ModelRequest["runId"],
        workspacePath:root, signal:controller.signal, tools:[],
        messages:[{ id:"question",role:"user",content:"example",createdAt:"" }],
      })) {
        events.push(event.type);
        if (event.type === "external-tool" && mode === "cancel") controller.abort();
      }
    };
    if (mode === "cancel") await expect(run()).rejects.toMatchObject({ name:"AbortError" });
    else {
      await run();
      expect(events.filter(e => e === "completed")).toHaveLength(1);
    }
    await vi.waitFor(() => expect(mine.some(alive)).toBe(false), { timeout: 3000 });
    expect(await neighbor.request("check")).toEqual(theirs);
    expect(theirs.every(alive)).toBe(true);
    const trace = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(trace.filter(row => row.threadId && row.threadId !== "mine")).toEqual([]);
    expect(JSON.stringify(diagnostics)).not.toMatch(/private|foreign|owned-process|fixture/);
    return { trace, diagnostics };
  } finally {
    rpc.close();
    neighbor.close();
    await Promise.all([rpc.processClosed, neighbor.processClosed]);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
}

it.each(["finish","cancel","survives"])(
  "checks only the owned Codex command through private pipe close on %s",
  async mode => {
    const { trace, diagnostics } = await exercise(mode);
    expect(trace.filter(e => e.method === "terminate")).toEqual([
      { method:"terminate", threadId:"mine", processId:"owned-process" },
    ]);
    expect(trace.filter(e => e.method === "list").map(e => e.cursor)).toEqual([
      undefined, "page-two", undefined, "page-two",
    ]);
    if (mode === "cancel") expect(trace[0].method).toBe("turn/interrupt");
    if (mode === "survives") expect(diagnostics).toContainEqual({
      operation:"cli.codex.background.unconfirmed.running",level:"warn",
    });
    else {
      expect(trace.some(e => e.method === "child-exit")).toBe(true);
      expect(diagnostics.filter(e => e.level === "warn")).toEqual([]);
    }
  }, 10000,
);

it("records unconfirmed cleanup and calls only thread clean with a legacy private Codex", async () => {
  const { trace, diagnostics } = await exercise("legacy");
  expect(trace.map(row => row.method)).toEqual(["list","clean"]);
  expect(diagnostics).toContainEqual({ operation:"cli.codex.background.unconfirmed.legacy",level:"warn" });
}, 10000);

it.each(["malformed","cyclic","timeout"])(
  "does not infer a stopped command or terminate by guess on a %s list",
  async mode => {
    const { trace, diagnostics } = await exercise(mode);
    expect(trace.every(e => e.method === "list")).toBe(true);
    expect(trace.length).toBeLessThanOrEqual(2);
    expect(diagnostics).toContainEqual({
      operation:"cli.codex.background.unconfirmed." + (mode === "timeout" ? "timeout" : "invalid"),level:"warn",
    });
  }, 10000,
);

it("never uses a thread-wide legacy cleanup without its own private pipe", async () => {
  const commands = new CodexBackgroundCommands();
  const request = vi.fn(async (method: string) => { throw new RpcRequestError(method, -32601, "unknown"); });
  const rpc = { request } as unknown as AgentRpc;
  const message = { method: "item/commandExecution/terminalInteraction", params: {
    threadId: "thread", turnId: "active", itemId: "interactive", processId: "stdin",
  } };
  commands.observe(message, "thread", "other");
  commands.observe(message, "other", "active");
  commands.observe({ ...message, id: 4 }, "thread", "active");
  await commands.finish(rpc, false);
  expect(request).not.toHaveBeenCalled();
  commands.observe(message, "thread", "active");
  expect(await commands.finish(rpc, true)).toBe("disconnected");
  expect(request).not.toHaveBeenCalled();
  expect(await commands.finish(rpc, false)).toBe("unavailable");
  expect(request.mock.calls.map(call => call[0])).toEqual(["thread/backgroundTerminals/list"]);
});

it("checks owned child commands separately even when a parent command survives", async () => {
  const commands = new CodexBackgroundCommands();
  for (const thread of ["parent", "child"]) {
    commands.observe({ method:"item/started", params: {
      threadId: thread, turnId: "turn", item: { type: "commandExecution", id: "item" },
    } }, thread, "turn");
  }
  const stopped = new Set<string>();
  const rpc = { request: async (method: string, params: { threadId:string; processId?:string }) => {
    if (method.endsWith("/terminate")) {
      expect(params.processId).toBe("shared-id");
      stopped.add(params.threadId);
      return { terminated:true };
    }
    return { data: params.threadId === "child" && stopped.has("child") ? []
      : [{ itemId:"item", processId:"shared-id" }] };
  } } as unknown as AgentRpc;
  expect(await commands.finish(rpc, false)).toBe("running");
  expect(stopped).toEqual(new Set(["parent", "child"]));
});
