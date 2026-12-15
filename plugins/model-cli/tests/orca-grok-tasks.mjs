import assert from "node:assert/strict";

// Run the same notifications and tool payloads through both production
// implementations. Compare lifecycle facts separately from the UI vocabulary.
export async function compareGrokTasks(upstream, local) {
  const { GROK_ACP_DIALECT: orca } = await upstream.import(
    "/src/main/acp/acp-dialects/grok-dialect.ts",
  );
  const { GrokTasks } = await local.import("/src/protocols/grok-activity.ts");
  const sessionId = "main",
    id = "task";
  const states = {
    completed: "completed",
    done: "completed",
    blocked: "failed",
    failed: "failed",
    working: "running",
    monitoring: "running",
    stopped: "failed",
    idle: "failed",
  };
  const params = (update) => ({ sessionId, update });
  let agents = 0,
    commands = 0,
    tools = 0;
  for (const status of [
    "completed",
    "success",
    "failed",
    "error",
    "cancelled",
    "killed",
    "stopped",
    "pending",
    "running",
    "unknown",
    "__proto__",
  ]) {
    const tracker = new GrokTasks(sessionId, "p");
    const method = "_x.ai/session_notification";
    const start = params({
      sessionUpdate: "subagent_spawned",
      subagent_id: id,
      parent_prompt_id: "p",
      description: "review",
    });
    tracker.observe(method, start);
    const row = tracker.drain()[0];
    assert.equal(
      row.input.description,
      orca.notification(method, start, 0).subagents[0].label,
    );
    const end = params({
      sessionUpdate: "subagent_finished",
      subagent_id: id,
      status,
      output: "<subagent_result>internal</subagent_result> done",
      tokens_used: 20,
    });
    const ref = orca.notification(method, end, 0).subagents[0];
    tracker.observe(method, end);
    const actual = tracker.drain()[0];
    assert.equal(actual.id, row.id);
    assert.equal(actual.status, states[ref.state] ?? "running");
    assert.equal(actual.input.tokens, ref.tokens);
    assert.equal(actual.output, ref.result ?? "");
    assert.equal(!!actual.input.cancelled, ref.state === "stopped");
    agents++;
  }
  for (const snapshot of [
    { exit_code: 0 },
    { exit_code: 7 },
    { signal: "TERM" },
    { error: "problem" },
    { explicitly_killed: true },
    { summary: "finished" },
  ]) {
    const tracker = new GrokTasks(sessionId, "p");
    const start = params({
      sessionUpdate: "task_backgrounded",
      task_id: id,
      description: "build",
    });
    tracker.observe("_x.ai/task_backgrounded", start);
    assert.equal(
      tracker.drain()[0].input.description,
      orca.notification("_x.ai/task_backgrounded", start, 0).backgroundTasks[0]
        .label,
    );
    const end = params({
      sessionUpdate: "task_completed",
      task_snapshot: { task_id: id, ...snapshot },
    });
    const ref = orca.notification("x.ai/task_completed", end, 0)
      .backgroundTasks[0];
    tracker.observe("x.ai/task_completed", end);
    const actual = tracker.drain()[0];
    assert.equal(actual.status, states[ref.state]);
    assert.equal(!!actual.input.cancelled, ref.state === "idle");
    assert.equal(actual.output, ref.error || ref.summary);
    commands++;
  }
  for (const [name, rawOutput] of [
    [
      "spawn_subagent",
      { type: "SubagentCompleted", subagent_id: id, output: "ready" },
    ],
    ["spawn_subagent", { type: "Text", text: "subagent_id: task" }],
    ["shell", { type: "BackgroundTaskStarted", task_id: id }],
  ]) {
    const tracker = new GrokTasks(sessionId, "p");
    const input = { description: "check" };
    const update = {
      sessionUpdate: "tool_call_update",
      toolCallId: "call",
      status: "completed",
      _meta: { "x.ai/tool": { name } },
      rawInput: input,
      rawOutput,
    };
    const tool = { name: orca.toolName(update), input };
    const agent = name === "spawn_subagent";
    const ref = (agent ? orca.toolSubagents : orca.toolBackgroundTasks)(
      update,
      tool,
    )[0];
    tracker.observe("session/update", params(update));
    const actual = tracker.drain()[0];
    assert.equal(actual.status, states[ref.state]);
    assert.equal(actual.input.description, ref.label);
    assert.equal(actual.output, ref.result ?? "");
    const calls = [];
    await tracker.stop({
      async request(method, params) {
        calls.push({ method, params });
        return {};
      },
    });
    const route = agent ? orca.subagentStop : orca.backgroundTaskStop;
    assert.deepEqual(
      calls,
      ref.state === "working" ? [route.request(sessionId, id)] : [],
    );
    tools++;
  }
  return { agents, commands, tools };
}
