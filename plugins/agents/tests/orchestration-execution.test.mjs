import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OrchestrationExecution } from "../src/orchestration-execution.ts";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-worker-execution-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const selection = {
    profileId: "local",
    model: "test",
    reasoningEffort: "default",
  };
  const role = {
    id: "member",
    name: "Reader",
    tools: ["read"],
    prompt: "Read.",
    selection,
  };
  const host = {
    pluginId: "yomni.agents",
    storagePath: directory,
    signal: new AbortController().signal,
    services: {},
  };
  const chat = {
    id: "lead",
    projectId: "project",
    messages: [],
    workspaceBinding: { resourceId: "work" },
    executionBinding: {
      kind: "team",
      owner: host.pluginId,
      members: [role, { ...role, id: "indirect" }],
      reportsTo: [{ memberId: "indirect", managerId: "member" }],
      execution: { selection },
    },
  };
  const state = {
    launches: 0,
    opens: 0,
    queue: [],
    deliveries: new Map(),
    run: undefined,
    worker: undefined,
    unknown: false,
  };
  const documents = new Map([[chat.id, chat]]);
  host.services.workerConversations = {
    call: async (_, { args: [id] }) => documents.get(id),
  };
  host.services.runScheduling = {
    subscribe: () => ({ async *[Symbol.asyncIterator]() {} }),
    async call(method, { args }) {
      switch (method) {
        case "prepareScheduled": {
          assert.equal(args[0].sessionId, "lead");
          assert.equal(args[3].reuseSession, true);
          state.worker ??= {
            id: "child",
            projectId: chat.projectId,
            messages: [],
            scheduledSource: {
              owner: host.pluginId,
              taskId: "dispatch",
              workbenchId: args[3].workbenchId,
            },
          };
          documents.set("child", state.worker);
          return { ...args[0], sessionId: "child" };
        }
        case "scheduledTaskWorkspace":
          return { worktreeId: "tree", branch: "task" };
        case "startScheduledRole":
          state.launches++;
          assert.deepEqual(args[1], role);
          assert.deepEqual(args[3].workflowTools, ["agent_worker_event"]);
          assert.equal(args[3].teamSessionId, chat.id);
          if (state.rejected) throw new Error("SCHEDULED_ROLE_START_REJECTED: denied by the provider");
          state.run = { runId: "actual", outcome: "running", text: "" };
          state.worker.delegateExecution = { selection };
          if (state.unknown) throw new Error("lost response");
          return { runId: "actual" };
        case "inspectScheduledTarget":
          return state.run ?? { outcome: "unknown" };
        case "scheduledRunSnapshot":
          assert.equal(args[1], state.run.runId);
          return state.run;
        case "stopScheduledRun":
          assert.equal(args[1], state.run.runId);
          state.run.outcome = "cancelled";
          return;
        default:
          throw new Error("unexpected method " + method);
      }
    },
  };
  host.services.workerTerminal = {
    async call(method, _, scope) {
      assert.equal(method, "openConversation");
      assert.equal(scope.sessionId, "child");
      state.opens++;
      return { terminalId: "conversation:child" };
    },
  };
  host.services.workerInput = {
    async call(_, input) {
      if (state.deliveries.has(input.idempotencyKey))
        return state.deliveries.get(input.idempotencyKey);
      if (documents.get(input.sessionId).run?.status === "running")
        throw new Error("CONVERSATION_INPUT_BUSY");
      const result = { runId: "followup" };
      state.deliveries.set(input.idempotencyKey, result);
      return result;
    },
  };
  host.services.workerControl = {
    async call(_, { args: [input] }) {
      const doc = documents.get(input.sessionId);
      doc.pendingInputs = [{ id: input.messageId, content: input.content }];
      state.queue.push(input);
    },
  };
  const input = {
    dispatchId: "dispatch",
    projectId: "project",
    coordinatorSessionId: "lead",
    title: "Read",
    task: "Read file",
    mode: "terminal",
    worktree: "new",
    roleId: "member",
  };
  const execution = new OrchestrationExecution(host);
  return { host, execution, chat, state, input };
}

test("one role run is launched across concurrent dispatches, visible before execution, and recovered after restart", async (t) => {
  const { host, execution, state, input } = await fixture(t);
  const prepared = [];
  const [first, replay] = await Promise.all([
    execution.launch(input, async (b) =>
      prepared.push([state.launches, b.sessionId]),
    ),
    execution.launch(input),
  ]);
  assert.deepEqual(first, replay);
  assert.deepEqual(first, {
    projectId: "project",
    sessionId: "child",
    worktreeId: "tree",
    ref: "task",
    terminalId: "conversation:child",
    runId: "actual",
  });
  assert.ok(
    prepared.every(([launches, id]) => launches === 0 && id === "child"),
  );
  const restarted = new OrchestrationExecution(host);
  assert.deepEqual(await restarted.launch(input), first);
  assert.equal((await restarted.inspect(input.dispatchId)).outcome, "running");
  assert.equal(state.launches, 1);
  assert.equal(state.opens, 1);
  await restarted.stop(input.dispatchId);
  assert.equal(
    (await restarted.inspect(input.dispatchId)).outcome,
    "cancelled",
  );
});

test("unresolved launch reconciles through the real selected run without another start", async (t) => {
  const { host, execution, state, input } = await fixture(t);
  state.unknown = true;
  await assert.rejects(execution.launch(input), /lost response/);
  const restarted = new OrchestrationExecution(host);
  assert.equal((await restarted.launch(input)).runId, "actual");
  assert.equal(state.launches, 1);
  await assert.rejects(
    restarted.launch({ ...input, task: "Another task" }),
    /different task/,
  );
});

test("an explicit host preflight refusal survives restart as a failed attempt without a second launch", async t => {
  const { host, execution, state, input } = await fixture(t);
  state.rejected = true;
  await execution.launch(input);
  const restarted = new OrchestrationExecution(host);
  assert.equal((await restarted.inspect(input.dispatchId)).outcome, "failed");
  await restarted.launch(input);
  assert.equal(state.launches, 1);
  assert.equal(state.run, undefined);
});

test("only the local team's direct reports can execute, and cancellation before launch survives restart", async (t) => {
  const { host, execution, chat, state, input } = await fixture(t);
  await assert.rejects(
    execution.launch({ ...input, roleId: "indirect" }),
    /direct reports/,
  );
  chat.executionBinding.owner = "elsewhere";
  await assert.rejects(execution.launch(input), /Agents team/);
  chat.executionBinding.owner = host.pluginId;
  await execution.stop(input.dispatchId);
  const restarted = new OrchestrationExecution(host);
  assert.equal(
    (await restarted.inspect(input.dispatchId)).outcome,
    "cancelled",
  );
  await assert.rejects(restarted.launch(input), /cancelled/);
  assert.equal(state.launches, 0);
});

test("question or report delivery wakes an idle parent and steers its active turn exactly once", async (t) => {
  const { execution, chat, state, input } = await fixture(t);
  await execution.deliverCoordinator(
    input.projectId,
    chat.id,
    "ask1",
    "Choose A or B",
  );
  chat.run = { status: "running", runId: "followup" };
  await execution.deliverCoordinator(
    input.projectId,
    chat.id,
    "ask1",
    "Choose A or B",
  );
  await execution.deliverCoordinator(
    input.projectId,
    chat.id,
    "note1",
    "Continue A",
  );
  await execution.deliverCoordinator(
    input.projectId,
    chat.id,
    "note1",
    "Continue A",
  );
  assert.equal(state.deliveries.size, 1);
  assert.equal(state.queue.length, 1);
  assert.equal(state.queue[0].timing, "steer");
});

test("worker transcript exposes only visible user and assistant text from the bound attempt", async (t) => {
  const { execution, state, input } = await fixture(t);
  await execution.launch(input);
  state.worker.messages = [
    { role: "system", content: "hidden" },
    {
      role: "user",
      content: "internal",
      contextMode: "compiled",
      contextInput: "visible prompt",
    },
    { role: "assistant", content: "visible answer", thinking: "secret" },
    { role: "tool", content: "internal result" },
  ];
  assert.deepEqual(await execution.transcript(input.dispatchId), [
    { role: "user", content: "visible prompt" },
    { role: "assistant", content: "visible answer" },
  ]);
  state.worker.scheduledSource.taskId = "different";
  await assert.rejects(
    execution.transcript(input.dispatchId),
    /another dispatch/,
  );
});

test("role display keeps team checks while dispatch still reads the complete record", async (t) => {
  const { host, execution, chat } = await fixture(t);
  const reads = [];
  host.services.workerConversations.call = async (method) => {
    reads.push(method);
    return chat;
  };
  const display = await execution.binding("project", "lead", "getForDisplay");
  assert.deepEqual(display.roles.map(({ id }) => id), ["member"]);
  assert.deepEqual(await execution.binding("project", "lead"), display);
  assert.deepEqual(reads, ["getForDisplay", "get"]);
  await assert.rejects(execution.binding("another", "lead", "getForDisplay"), /active conversation/);
});
