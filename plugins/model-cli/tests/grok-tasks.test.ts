import { it, expect } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { AcpRuntime } from "../src/protocols/acp-runtime";
import { grokExtensions } from "../src/protocols/grok-acp";
import { grokActivity } from "../src/protocols/grok-activity";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";

type Tool = Extract<AgentEvent, { type: "external-tool" }>;
const sessionId = "main";
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

async function fixture(stopError = false) {
  const diagnostics: unknown[] = [];
  const controller = new AbortController();
  const events: AgentEvent[] = [],
    saved: ThreadBinding[] = [];
  const calls: { method: string; params: any }[] = [];
  let send!: (m: RpcMessage) => void;
  let done!: (value: object) => void;
  let ready!: (id: string) => void;
  const started = new Promise<string>((resolve) => {
    ready = resolve;
  });
  const rpc: AgentRpc = {
    subscribe(fn) {
      send = fn;
      return () => {};
    },
    close() {},
    reply() {
      throw new Error("Unexpected reply");
    },
    reject() {
      throw new Error("Unexpected rejection");
    },
    notify(method, params) {
      calls.push({ method, params });
    },
    async request<T>(method: string, params: any): Promise<T> {
      calls.push({ method, params });
      if (method === "initialize") return { protocolVersion: 1 } as T;
      if (method === "session/new") return { sessionId } as T;
      if (method === "session/prompt") {
        ready(params._meta.promptId);
        return new Promise<T>((resolve) => {
          done = (v) => resolve(v as T);
        });
      }
      if (stopError && method === "_x.ai/task/kill")
        return { result: { taskId: "other", outcome: "killed" } } as T;
      if (stopError && method === "_x.ai/subagent/cancel")
        throw new Error("private note");
      if (method === "_x.ai/task/kill")
        return { result: { taskId: params.taskId, outcome: "killed" } } as T;
      if (method === "_x.ai/subagent/cancel")
        return {
          result: { subagentId: params.subagentId, cancelled: true },
        } as T;
      throw new Error(method);
    },
  };
  const runner = new AcpRuntime(
    () => rpc,
    {
      load: async () => undefined,
      save: async (_, b) => {
        saved.push(b);
      },
      approve: async () => false,
      diagnostic(value) {
        diagnostics.push(value);
      },
    },
    { model: "m", profileId: "x", reasoningEffort: "none" },
    { extensions: grokExtensions, activity: grokActivity },
  );
  const finished = (async () => {
    for await (const event of runner.run({
      sessionId: "local" as ModelRequest["sessionId"],
      runId: "id" as ModelRequest["runId"],
      tools: [],
      messages: [{ role: "user", id: "1", content: "run", createdAt: "" }],
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2200)]),
    }))
      events.push(event);
  })().then(
    () => "ok",
    (error) => String(error),
  );
  const promptId = await started;
  const update = (u: object, method = "x.ai/session_notification", more = {}) =>
    send({ method, params: { sessionId, update: u, ...more } });
  const agent = (id: string) =>
    update({
      sessionUpdate: "subagent_spawned",
      parent_prompt_id: promptId,
      subagent_id: id,
      description: "review",
    });
  const background = (id: string) =>
    update(
      {
        sessionUpdate: "task_backgrounded",
        task_id: id,
        description: "build",
        summary: "starting",
      },
      "_x.ai/task_backgrounded",
    );
  const settle = async () => {
    done({ stopReason: "end_turn" });
    await tick();
  };
  const rows = () =>
    events.filter((e): e is Tool => e.type === "external-tool");
  return {
    controller,
    diagnostics,
    finished,
    events,
    calls,
    saved,
    update,
    agent,
    background,
    settle,
    rows,
    promptId,
  };
}
it("keeps the parent checkpoint and diagnoses uncertain child stops without raw RPC data", async () => {
  const f = await fixture(true);
  f.agent("worker");
  f.background("command");
  await f.settle();
  f.controller.abort();
  expect(await f.finished).toContain("Abort");
  expect(f.saved.at(-1)?.pending).toBeFalsy();
  expect(f.diagnostics).toEqual([
    { level: "warn", operation: "cli.grok.child-stop", code: "UNAVAILABLE" },
  ]);
});
it("keeps Grok foreground and background children distinct across a parent receipt", async () => {
  const f = await fixture();
  f.agent("a");
  f.background("b");
  f.update({
    sessionUpdate: "subagent_progress",
    subagent_id: "a",
    tokens_used: 45,
  });
  await f.settle();
  expect(f.events.some((e) => e.type === "completed")).toBe(false);
  expect(f.saved.at(-1)?.pending).toBeFalsy();
  f.update(
    {
      sessionUpdate: "task_completed",
      task_snapshot: { task_id: "b", exit_code: 2, error: "build failed" },
    },
    "x.ai/task_completed",
  );
  f.update(
    {
      sessionUpdate: "subagent_finished",
      subagent_id: "a",
      status: "success",
      output: "<subagent_meta>private</subagent_meta> result",
    },
    "_x.ai/session/update",
  );
  expect(await f.finished).toBe("ok");
  const finished = f.rows().filter((e) => e.status !== "running");
  expect(finished).toMatchObject([
    {
      name: "backgroundTask",
      status: "failed",
      commandOutcome: { exitCode: 2 },
      output: "build failed",
    },
    {
      name: "subAgent",
      status: "completed",
      output: "result",
      input: { description: "review", tokens: 45 },
    },
  ]);
  expect(JSON.stringify(f.rows())).not.toMatch(/private|starting/);
});
it("stops only still-active Grok tasks via the correct native routes", async () => {
  const f = await fixture();
  f.agent("agent");
  f.background("command");
  f.background("old");
  f.update(
    {
      sessionUpdate: "task_completed",
      task_snapshot: { task_id: "old", exit_code: 0 },
    },
    "x.ai/task_completed",
  );
  await f.settle();
  f.controller.abort();
  expect(await f.finished).toContain("Abort");
  expect(f.calls.slice(3)).toEqual([
    {
      method: "_x.ai/subagent/cancel",
      params: { sessionId, subagentId: "agent" },
    },
    { method: "_x.ai/task/kill", params: { sessionId, taskId: "command" } },
  ]);
});
it("ignores foreign roots, other prompts, historical, unknown and duplicate children", async () => {
  const f = await fixture();
  f.update({
    sessionUpdate: "subagent_spawned",
    subagent_id: "foreign",
    parent_prompt_id: "other",
  });
  f.update(
    { sessionUpdate: "subagent_spawned", subagent_id: "replay" },
    "session/update",
    { _meta: { isReplay: true } },
  );
  f.update(
    { sessionUpdate: "subagent_spawned", subagent_id: "alien" },
    "session/update",
    { sessionId: "other" },
  );
  f.agent("a");
  f.agent("a");
  await f.settle();
  f.background("late");
  for (const id of ["unknown", "a", "a"])
    f.update({
      sessionUpdate: "subagent_finished",
      subagent_id: id,
      status: "completed",
      output: id,
    });
  expect(await f.finished).toBe("ok");
  expect(f.rows().map((e) => [e.status, e.output])).toEqual([
    ["running", ""],
    ["completed", "a"],
  ]);
});
it("combines sparse tool frames, subagent acknowledgements and multi-result reads", async () => {
  const f = await fixture();
  const tool = (u: object) =>
    f.update(
      { sessionUpdate: "tool_call_update", status: "completed", ...u },
      "session/update",
    );
  tool({
    sessionUpdate: "tool_call",
    status: "pending",
    toolCallId: "1",
    title: "Launching",
    _meta: { "x.ai/tool": { name: "spawn_subagent" } },
    rawInput: { description: "review" },
  });
  tool({
    toolCallId: "1",
    rawOutput: { type: "Text", text: "subagent_id: agent" },
  });
  tool({
    toolCallId: "2",
    rawOutput: {
      type: "BackgroundTaskStarted",
      task_id: "command",
      description: "compile",
    },
  });
  await f.settle();
  tool({
    toolCallId: "3",
    rawOutput: {
      type: "TaskOutput",
      MultiResult: {
        results: [
          {
            task_id: "agent",
            command: "[subagent:review]",
            status: "success",
            output: "OK",
          },
          {
            task_id: "unknown",
            command: "[subagent:review]",
            status: "success",
            output: "foreign",
          },
          { task_id: "command", exit_code: 0, summary: "compiled" },
        ],
      },
    },
  });
  expect(await f.finished).toBe("ok");
  expect(
    f
      .rows()
      .filter((r) => r.id === "1")
      .map((r) => r.name),
  ).toEqual(["spawn_subagent", "spawn_subagent"]);
  expect(
    f
      .rows()
      .filter((r) => r.output)
      .map((r) => r.output),
  ).toEqual(["OK", "compiled"]);
});
it.each(["tool", "receipt"])(
  "does not wait for an already killed task (%s)",
  async (mode) => {
    const f = await fixture();
    f.background("one");
    f.agent("two");
    f.update(
      {
        sessionUpdate: "tool_call",
        toolCallId: "kill",
        status: "completed",
        _meta: { "x.ai/tool": { name: "kill_command_or_subagent" } },
        rawInput: { task_ids: ["one", "two", "stray"] },
        ...(mode === "receipt" && {
          rawOutput: {
            type: "KillTask",
            MultiResult: {
              results: [
                { task_id: "one", outcome: "killed" },
                { task_id: "two", command: "[subagent]", outcome: "killed" },
              ],
            },
          },
        }),
      },
      "session/update",
    );
    await f.settle();
    expect(await f.finished).toBe("ok");
    expect(
      f
        .rows()
        .filter((r) => r.status === "failed")
        .map((r) => r.name),
    ).toEqual(["backgroundTask", "subAgent"]);
  },
);
