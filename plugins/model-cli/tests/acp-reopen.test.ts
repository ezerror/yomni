import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import { createAdapters } from "../src/adapters/registry";
import type { ThreadBinding } from "../src/adapter";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

// Exercise the registered adapter through the real stdio peer. In particular,
// a generic -32602 must not trigger a session lookup or a second prompt.
async function fixture(mode: string, adapterId = "opencode") {
  const root = await mkdtemp(join(tmpdir(), "yomni-reopen-"));
  roots.push(root);
  const cwd = join(root, "work");
  const moved = join(cwd, "新位置 #2");
  const stop = new AbortController();
  await mkdir(moved, { recursive: true });
  const log = join(root, "calls.jsonl");
  const executable = join(root, "peer.cjs");
  await writeFile(executable, `
    const mode = ${JSON.stringify(mode)};
    const cwd = ${JSON.stringify(cwd)};
    const moved = ${JSON.stringify(moved)};
    const send = obj => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...obj})+"\\n");
    const saved = "original";
    let prompt, terminalId;
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const {id,method,params,result} = JSON.parse(line);
      if (!method && id === 101) {
        terminalId = result.terminalId;
        return send({id:102,method:"terminal/wait_for_exit",params:{terminalId,sessionId:saved}});
      }
      if (!method && id === 102)
        return send({id:103,method:"terminal/output",params:{terminalId,sessionId:saved}});
      if (!method && id === 103) {
        send({method:"session/update",params:{sessionId:saved,update:{
          sessionUpdate:"agent_message_chunk",content:{type:"text",text:result.output}
        }}});
        return send({id:prompt,result:{sessionId:saved,stopReason:"end_turn"}});
      }
      require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({method,params})+"\\n");
      const reply = result => send({id,result});
      const update = update => send({method:"session/update",params:{sessionId:saved,update}});
      if (method === "initialize") return reply({protocolVersion:1,agentCapabilities:{
        loadSession:true,sessionCapabilities:{
          ...(mode !== "no-list" && {list:{}}), ...(mode === "resume" && {resume:{}})
        }
      }});
      if (method === "session/list") {
        if (mode === "stop" && params.cursor) return;
        if (mode === "failed-list") return send({id,error:{code:-32000,message:"list failed"}});
        if (!params.cursor || mode === "cycle")
          return reply({sessions:[{sessionId:"another",cwd:moved}],nextCursor:"page2"});
        if (mode === "missing") return reply({sessions:[]});
        if (mode === "malformed") return reply({sessions:[{sessionId:saved}]});
        const path = mode === "outside" ? ${JSON.stringify(root)} : mode === "same" ? cwd :
          mode === "relative" ? "relative" : moved;
        return reply({sessions:[{sessionId:saved,cwd:path}]});
      }
      if (method === "session/load" || method === "session/resume") {
        if (params.cwd === cwd || mode === "twice") {
          update({sessionUpdate:"session_info_update",title:"old title"});
          update({sessionUpdate:"config_option_update",configOptions:[{id:"stale",type:"select"}]});
          const data = {sessionId: mode === "wrong-session" ? "other" : saved,
            cwd: mode === "wrong-folder" ? moved : cwd, ...(mode === "extra" && {model:"invalid"})};
          return send({id,error:{code: mode === "auth" ? -32000 : -32602,message:"open failed",data}});
        }
        if (params.cwd !== moved) return send({id,error:{code:-32602,message:"wrong cwd"}});
        update({sessionUpdate:"session_info_update",title:"restored title"});
        update({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"old reply"}});
        return reply({sessionId:mode === "foreign" ? "different" : saved});
      }
      if (method === "session/prompt") {
        if (mode === "terminal") {
          prompt = id;
          return send({id:101,method:"terminal/create",params:{
            sessionId:saved,command:process.execPath,args:["-e","process.stdout.write(process.cwd())"]
          }});
        }
        update({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"fresh"}});
        return reply({sessionId:saved,stopReason:"end_turn"});
      }
      send({id,error:{code:-32601,message:"unexpected method"}});
    });
  `);
  const adapter = createAdapters(root, async () => {}).find(item => item.descriptor.id === adapterId)!;
  const saved: ThreadBinding[] = [];
  const sessionId = "chat" as ModelRequest["sessionId"];
  const runtime = adapter.runtime({
    id: "c", name: "test", executable, enabled: true, models: ["test"], adapterId, authentication: "cli", updatedAt: "",
  }, {
    sessionId, projectId: "project", workspacePath: cwd, content: "next",
    selection: { profileId: "c", model: "test", reasoningEffort: "none" },
  }, {
    load: async () => ({ threadId: "original", lastMessageId: "first" }),
    save: async (_, row) => { saved.push(row); },
    approve: async () => mode === "terminal",
    mcpServers: async () => mode === "pinned-mcp"
      ? [{ id: "m", name: "m", enabled: true, command: "fixture", args: [], transport: "stdio", cwd }]
      : [],
  });
  const run = async () => {
    const events: AgentEvent[] = [];
    for await (const event of runtime.run({
      sessionId, runId: "r" as ModelRequest["runId"], tools: [], signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]),
      projectId: "project", workspacePath: cwd, messages: [
        { id: "first", role: "user", content: "old", createdAt: "" },
        { id: "second", role: "user", content: "next", createdAt: "" },
      ],
    })) events.push(event);
    return events;
  };
  const calls = async () => (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  return { run, saved, calls, cwd, moved, stop };
}

it("runs a terminal without an explicit cwd in the restored subfolder", async () => {
  const f = await fixture("terminal");
  expect(await f.run()).toContainEqual({ type: "text-delta", text: f.moved });
});

it("does not restart or deliver if stopped while listing the next page", async () => {
  const f = await fixture("stop");
  const rejected = expect(f.run()).rejects.toThrow();
  await vi.waitFor(async () => {
    expect((await f.calls()).filter(c => c.method === "session/list")).toHaveLength(2);
  }, { timeout: 3000 });
  f.stop.abort();
  await rejected;
  expect((await f.calls()).map(c => c.method)).toEqual(["initialize", "session/load", "session/list", "session/list"]);
  expect(f.saved).toEqual([]);
});

it.each(["load", "resume"])("looks up the exact OpenCode folder and retries %s only once", async method => {
  const f = await fixture(method);
  expect(await f.run()).toEqual([
    { type: "session-title", title: "restored title" }, { type: "text-delta", text: "fresh" }, { type: "completed" },
  ]);
  const calls = await f.calls();
  expect(calls.map(c => c.method)).toEqual([
    "initialize", "session/" + method, "session/list", "session/list", "session/" + method, "session/prompt",
  ]);
  expect(calls[1].params.cwd).toBe(f.cwd);
  expect(calls[2].params).toEqual({});
  expect(calls[3].params).toEqual({ cursor: "page2" });
  expect(calls[4].params).toEqual({ cwd: f.moved, sessionId: "original", mcpServers: [] });
  expect(calls[5].params).toEqual({ sessionId: "original", prompt: [{ type: "text", text: "next" }] });
  expect(f.saved).toHaveLength(2);
  expect(f.saved[1]?.threadId).toBe("original");
  expect(f.saved[1]?.adapterState).not.toMatchObject({ configOptions: [{ id: "stale" }] });
});

it.each(["wrong-session", "wrong-folder", "auth", "extra", "no-list", "other-vendor"])(
  "does not search unrelated folders on %s", async mode => {
    const f = await fixture(mode, mode === "other-vendor" ? "kilo" : "opencode");
    await expect(f.run()).rejects.toThrow(/open failed/);
    expect((await f.calls()).map(c => c.method)).toEqual(["initialize", "session/load"]);
    expect(f.saved).toEqual([]);
  },
);

it.each(["same", "missing", "cycle", "malformed", "relative", "outside", "failed-list", "twice", "foreign", "pinned-mcp"])(
  "does not submit or replace an uncertain session (%s)", async mode => {
    const f = await fixture(mode);
    await expect(f.run()).rejects.toThrow();
    const calls = await f.calls();
    expect(calls.filter(c => c.method === "session/list")).toHaveLength(mode === "failed-list" ? 1 : 2);
    expect(calls.filter(c => c.method === "session/load")).toHaveLength(["twice", "foreign"].includes(mode) ? 2 : 1);
    expect(calls.some(c => c.method === "session/new" || c.method === "session/prompt")).toBe(false);
    expect(f.saved).toEqual([]);
  },
);
