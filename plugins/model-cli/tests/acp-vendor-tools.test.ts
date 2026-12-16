import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import { createAdapters } from "../src/adapters/registry";

const result = "first\r\nsecond\r\nCommand failed with exit code: -2.";
const block = (text: string) => ({ type: "content", content: { type: "text", text } });
const path = join(tmpdir(), "示例 file#1.ts");
const uri = pathToFileURL(path).href;
const updates = [
  { toolCallId: "shell", kind: "execute", title: "Bash", status: "in_progress", content: [block("streamed argument")] },
  { toolCallId: "file", status: "completed", content: [{ type: "diff", path: uri, newText: "new" }] },
  { toolCallId: "shell", status: "failed", rawOutput: result, content: [block(result), block("note")] },
  { toolCallId: "quiet", status: "completed", rawOutput: "Command executed successfully." },
  { toolCallId: "plain", status: "completed", rawOutput: "Command failed with exit code: 7." },
  { toolCallId: "bad", status: "completed", content: [{ type: "diff", path: "file:///%ZZ", newText: "raw" }] },
  { toolCallId: "echo", status: "failed", rawOutput: "Process exited with code 8\nCommand failed with exit code: 8." },
  { toolCallId: "other", status: "failed", rawOutput: "missing receipt" },
  { toolCallId: "nested", kind: "execute", status: "completed", rawOutput: { metadata: { output: "nested output", exit: 3 } } },
  { toolCallId: "flat", status: "completed", content: [block("one")], rawOutput: {
    stdout: "one", stderr: "two", exit_code: 0, metadata: { output: "stale", exit: 3 },
  } },
  { toolCallId: "null", status: "completed", rawOutput: { output: "top", metadata: { output: "fallback", exit: null } } },
];
async function runVendor(adapterId: string, frames: unknown[] = [], trailing:unknown[] = [], repeatEnd = false) {
  const root = await mkdtemp(join(tmpdir(), "yomni-acp-vendor-"));
  const executable = join(root, "peer.cjs");
  try {
    await writeFile(executable, `
      const send = frame => process.stdout.write(JSON.stringify({jsonrpc:"2.0", ...frame})+"\\n");
      require("node:readline").createInterface({input:process.stdin}).on("line", line => {
        const {id, method, params} = JSON.parse(line);
        if (method === "initialize") {
          const enabled = params.clientCapabilities._meta?.["opencode/child-session-updates"] === true;
          if (${frames.length > 0}) send({method:"session/update",params:{
            sessionId:"current",update:{sessionUpdate:"session_info_update",title:String(enabled),
              _meta:{"opencode/retry":{attempt:15}}}
          }});
          return send({id,result:{protocolVersion:1}});
        }
        if (${adapterId === "droid"} && (method === "session/new" || method === "session/set_config_option")) {
          return send({id,result:{sessionId:"current",configOptions:[{
            type:"select",id:"policy",category:"mode",currentValue:params.value ?? "normal",
            options:[{value:"normal",name:"Normal"}],
          }]}});
        }
        if (method === "session/new") return send({id,result:{sessionId:"current"}});
        if (method === "session/prompt") {
          for (const frame of ${JSON.stringify(frames)}) send(frame);
          for (const update of ${JSON.stringify(frames.length ? [] : updates)}) {
            send({method:"session/update",params:{sessionId:"current",update:{sessionUpdate:"tool_call_update",...update}}});
          }
          send({id,result:{stopReason:"end_turn"}});
          if (${repeatEnd}) send({id,result:{stopReason:"end_turn"}});
          return setTimeout(()=>{for(const frame of ${JSON.stringify(trailing)})send(frame);},25);
        }
        send({id,result:{}});
      });
    `);
    const adapter = createAdapters(root, async () => {}).find((a) => a.descriptor.id === adapterId)!;
    const sessionId = "test" as ModelRequest["sessionId"];
    const runtime = adapter.runtime({
      id: "test", adapterId, name: "test", executable, models: ["test"],
      enabled: true, authentication: "cli", updatedAt: "",
    }, {
      sessionId, projectId: "test", content: "sample", selection: { profileId: "test", model: "test", reasoningEffort: "none" },
    }, {
      load: async () => undefined, save: async () => {}, approve: async () => false,
    });
    const tools = [];
    const events: AgentEvent[] = [];
    for await (const event of runtime.run({
      sessionId, runId: "run" as ModelRequest["runId"], workspacePath: root,
      tools: [], signal: AbortSignal.timeout(5_000),
      messages: [{ id: "one", createdAt: "", role: "user", content: "sample" }],
    })) {
      events.push(event);
      if (event.type === "external-tool") tools.push(event);
    }
    expect(events.at(-1)?.type).toBe("completed");
    return { tools, events };
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
async function run(adapterId: string) {
  const { tools } = await runVendor(adapterId);
  expect(tools.map(({ id }) => id)).toEqual(updates.map(({ toolCallId }) => toolCallId));
  return tools;
}

const sessionUpdate = (update: unknown, sessionId = "current") => ({
  method: "session/update", params: { sessionId, update },
});
const retry = (attempt: number | null, sessionId?: string) => sessionUpdate({
  sessionUpdate: "session_info_update",
  _meta: { "opencode/retry": attempt === null ? null : {
    attempt, error: { status: 429, message: "Rate limit reached; retrying shortly." },
  } },
}, sessionId);
const child = (frame: object) => ({
  method: "opencode/session/child_update",
  params: { rootSessionId: "current", parentSessionId: "current", childSessionId: "child", ...frame },
});
const status = (status: string) => child({ type: "status", status });
const says = (messageId: string, text: string) => child({ type: "update", update: {
  sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text },
} });
const childTool = child({ type: "update", update: { sessionUpdate: "tool_call", toolCallId: "internal" } });
const parent = (toolCallId: string, result = "completed") => sessionUpdate({
  sessionUpdate: "tool_call_update", toolCallId, status: result,
  rawOutput: { metadata: { sessionID: "child", status: result } },
});

it.each([true,false])("keeps confirmed background work over a real ACP pipe (early run %s)",async early=>{
  const launch=sessionUpdate({sessionUpdate:"tool_call_update",toolCallId:"spawn",status:"completed",
    rawOutput:{metadata:{sessionID:"child",status:"running"}}});
  const {events,tools}=await runVendor("opencode",[status("created"),launch,...(early?[status("running")]:[])],[
    ...(!early?[status("running")]:[]),says("b","后台结果"),status("completed"),
  ]);
  expect(events.at(-1)?.type).toBe("completed");
  expect(tools.at(-1)).toMatchObject({status:"completed",name:"subAgent",output:"后台结果"});
  expect(events.some(e=>e.type==="text-delta")).toBe(false);
});

it("projects a foreground child's own command and a sparse result on the same row",async()=>{
  const report=(update:object)=>child({type:"update",title:"Check",update});
  const {tools}=await runVendor("opencode",[status("running"),
    report({sessionUpdate:"tool_call",toolCallId:"child:private",title:"Check: shell",rawInput:{command:"test"}}),
    report({sessionUpdate:"tool_call_update",toolCallId:"child:private",status:"completed",content:[block("ok")]}),
    says("final","finished"),status("completed"),parent("one")]);
  expect(tools).toHaveLength(3);
  expect(tools[0]?.id).toBe(tools[1]?.id);
  expect(tools[1]).toMatchObject({name:"shell",status:"completed",input:{command:"test"},output:"ok"});
  expect(tools.at(-1)?.output).toBe("finished");
  expect(JSON.stringify(tools)).not.toContain("child:private");
});

it("updates one OpenCode retry per burst without echoing it into the final answer", async () => {
  const { events } = await runVendor("opencode", [
    retry(3), retry(null, "other"), retry(4), retry(null), retry(1),
    sessionUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "reply" } }),
  ]);
  const rows = events.filter(event => event.type === "activity-message");
  expect(rows).toHaveLength(3);
  expect(rows[0]!.text).toContain("Rate limit reached; retrying shortly.");
  expect(rows[0]!.text).toContain("3");
  expect(rows[1]!.text).toContain("4");
  expect(rows[1]!.id).toBe(rows[0]!.id);
  expect(rows[2]!.id).not.toBe(rows[0]!.id);
  expect(events.filter(event => event.type === "text-delta")).toEqual([{ type: "text-delta", text: "reply" }]);
});

it("uses each OpenCode child run's own last reply across tools and reruns", async () => {
  const { tools, events } = await runVendor("opencode", [
    status("created"), status("running"), says("a", "Checking."), childTool,
    says("b", "FIR"), says("b", "ST"), status("completed"), parent("one"),
    status("running"), says("c", "Checking."), childTool, status("completed"), parent("two"),
    status("running"), says("d", "Checking. "), childTool, says("d", "THIRD"), status("completed"), parent("three"),
    parent("four"),
  ]);
  expect(tools.map(({ id, output }) => [id, output]))
    .toEqual([["one", "FIRST"], ["two", ""], ["three", "Checking. THIRD"], ["four", ""]]);
  expect(events.some(event => event.type === "text-delta")).toBe(false);
  expect(events).toContainEqual({ type: "session-title", title: "true" });
});

it("uses a child's own failure and ignores late, foreign, and replayed reports", async () => {
  const { tools } = await runVendor("opencode", [
    status("running"), says("a", "partial"),
    child({ type: "status", status: "failed", error: { message: "Rate limit reached;\ntry again." } }),
    parent("failed", "failed"),
    says("b", "late"), status("completed"), parent("late"),
    child({ type: "status", status: "running", rootSessionId: "other" }),
    says("c", "foreign"), status("completed"), parent("other"),
    child({ type: "status", status: "running", _meta: { isReplay: true } }),
    says("d", "replay"), status("completed"), parent("replay"),
  ]);
  expect(tools.map(tool => tool.output)).toEqual(["Rate limit reached; try again.", "", "", ""]);
});

it("preserves parent details and refuses ambiguous, truncated or interrupted child results", async () => {
  const ended = [status("running"), says("msg", "child text"), status("completed")];
  const result = (toolCallId: string, text: string, truncated = false) => sessionUpdate({
    sessionUpdate: "tool_call_update", toolCallId, status: "completed", content: [block(text)],
    rawOutput: { metadata: { sessionID: "child", status: "completed", truncated } },
  });
  const { tools } = await runVendor("opencode", [
    ...ended, result("details", "authoritative details"),
    ...ended, result("partial", "", true),
    status("running"), says("a", "partial"), status("interrupted"), parent("interrupted"),
    ...ended, ...ended, parent("ambiguous"),
  ]);
  expect(tools.map(tool => tool.output)).toEqual(["authoritative details", "", "", ""]);
});

it("does not treat malformed retries, setup history or raw exception traces as live messages", async () => {
  const { events } = await runVendor("opencode", [[], { attempt: -1 }, {
    error: { message: "Internal failure\n  at process (path:2)" },
  }].map(value => sessionUpdate({ sessionUpdate: "session_info_update", _meta: { "opencode/retry": value } })));
  expect(events.some(event => event.type === "activity-message")).toBe(false);
});

it.each(["kilo", "custom-acp"])("keeps OpenCode notifications out of %s", async adapter => {
  const { tools, events } = await runVendor(adapter, [
    retry(1), status("running"), says("a", "private"), status("completed"), parent("parent"),
  ]);
  expect(tools[0]?.output).toBe("");
  expect(events.some(event => event.type === "activity-message")).toBe(false);
  expect(events).toContainEqual({ type: "session-title", title: "false" });
});

it("separates Kimi arguments, output and exit codes without duplicating a result", async () => {
  const tools = await run("kimi");
  expect(tools[0]?.output).toBe("");
  expect(tools[2]).toMatchObject({ status: "failed", output: "first\r\nsecond\nnote", commandOutcome: { exitCode: -2 } });
  expect(tools[3]).toMatchObject({ output: "", commandOutcome: { exitCode: 0 } });
  expect(tools[4]?.commandOutcome).toBeUndefined();
  expect(tools[4]?.output).toBe("Command failed with exit code: 7.");
  expect(tools[6]).toMatchObject({ output: "", commandOutcome: { exitCode: 8 } });
  expect(tools[7]?.output).toBe("missing receipt");
  expect(tools[1]?.output).toBe(uri + "\nnew");
});

it.each(["kiro", "kimi", "opencode", "droid"])("separates %s tool output from an optional final reply", async id => {
  const tool = sessionUpdate({
    sessionUpdate: "tool_call_update", toolCallId: "shell", status: "completed", content: [block("Output: foo")],
  });
  const answer = sessionUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Here are the files." } });
  for (const reply of [false, true]) {
    const { tools, events } = await runVendor(id, reply ? [tool, answer] : [tool]);
    expect(tools).toHaveLength(1);
    expect(tools[0]?.output).toBe("Output: foo");
    expect(events.filter(e => e.type === "text-delta")).toEqual(
      reply ? [{ type: "text-delta", text: "Here are the files." }] : [],
    );
  }
});

it("turns Kiro diff URIs into readable file paths and preserves malformed URIs", async () => {
  const tools = await run("kiro");
  expect(tools[1]?.output).toBe(path + "\nnew");
  expect(tools[5]?.output).toBe("file:///%ZZ\nraw");
  expect(tools[2]?.commandOutcome).toBeUndefined();
});

it.each(["opencode", "kilo"])("preserves command results and rejects a false success for %s", async (id) => {
  const tools = await run(id);
  expect(tools[2]?.commandOutcome).toBeUndefined();
  expect(tools[8]).toMatchObject({ status: "failed", output: "nested output", commandOutcome: { exitCode: 3 } });
  expect(tools[9]).toMatchObject({ status: "completed", output: "one\ntwo", commandOutcome: { exitCode: 0 } });
  expect(tools[10]?.output).toBe("top");
  expect(tools[10]?.commandOutcome).toBeUndefined();
});

it.each(["custom-acp", "trae-cli", "reasonix", "vibe"])(
  "keeps vendor rules out of %s", async (id) => {
    const tools = await run(id);
    expect(tools[0]?.output).toBe("streamed argument");
    expect(tools[1]?.output).toBe(uri + "\nnew");
    expect(tools[2]?.output).toBe(result + "\nnote");
    expect(tools[2]?.commandOutcome).toBeUndefined();
    expect(tools[8]?.commandOutcome).toBeUndefined();
  },
);

it.each([true, false])("keeps only the actual Kiro reply across duplicate end receipts (reply %s)", async reply => {
  const tool = sessionUpdate({
    sessionUpdate: "tool_call_update", toolCallId: "shell", status: "completed", content: [block("Output: foo")],
  });
  const answer = sessionUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Here are the files." } });
  const { tools, events } = await runVendor("kiro", reply ? [tool,answer] : [tool], [], true);
  expect(tools.map(tool => tool.output)).toEqual(["Output: foo"]);
  expect(events.filter(event => event.type === "text-delta")).toEqual(
    reply ? [{type:"text-delta",text:"Here are the files."}] : []);
  expect(events.filter(event => event.type === "completed")).toHaveLength(1);
});
