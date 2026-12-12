import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OrchestrationStore } from "../src/orchestration-store.ts";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "yomni-orchestration-"));
  const stores = [];
  async function open() {
    const store = new OrchestrationStore(dir);
    await store.load();
    stores.push(store);
    return store;
  }
  t.after(async () => {
    for (const store of stores) store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const store = await open();
  const apply = (action) => store.mutate("project", "coordinator", action);
  await apply({ type: "createRun", id: "run", title: "Build and review" });
  return {
    store,
    open,
    apply,
    snapshot: () => store.snapshot("project", "coordinator"),
  };
}

const task = (id, deps = [], extra = {}) => ({
  type: "createTask",
  runId: "run",
  id,
  title: id,
  spec: `Work for ${id}`,
  deps,
  ...extra,
});
const status = (state, id) => state.tasks.find((row) => row.id === id).status;
const attempt = (state, id) =>
  state.tasks.find((row) => row.id === id).currentDispatchId;
const report = (dispatchId, outcome = "succeeded") => ({
  type: "report",
  dispatchId,
  outcome,
  body: `Worker ${outcome}`,
});

test("active capacity is shared across database connections; cancellation needs a confirmed stop", async (t) => {
  const { store, apply, open, snapshot } = await fixture(t);
  const other = await open();
  for (let i = 0; i < 5; i++) await apply(task(String(i)));
  const starts = await Promise.allSettled(
    Array.from({ length: 5 }, (_, i) =>
      (i % 2 === 0 ? store : other).mutate("project", "coordinator", {
        type: "start",
        taskId: String(i),
      }),
    ),
  );
  assert.equal(
    starts.filter((reply) => reply.status === "fulfilled").length,
    4,
  );
  const running = snapshot().dispatches[0];
  const waiting = await apply({
    type: "awaitingInput",
    dispatchId: running.id,
    value: true,
  });
  assert.equal(waiting.dispatches[0].awaitingInput, true);
  assert.deepEqual(
    await apply({ type: "awaitingInput", dispatchId: running.id, value: true }),
    waiting,
  );
  await apply({ type: "requestStop", dispatchId: running.id });
  const requested = snapshot();
  assert.equal(requested.dispatches[0].stopRequested, true);
  assert.equal(status(requested, running.taskId), "dispatched");
  await apply({ type: "requestStop", dispatchId: running.id });
  assert.deepEqual(snapshot(), requested);
  await assert.rejects(apply({ type: "cancelTask", taskId: running.taskId }));
  await apply({
    type: "unknown",
    dispatchId: running.id,
    body: "Cannot yet confirm process exit.",
  });
  await assert.rejects(apply({ type: "retry", taskId: running.taskId }));
  await apply(report(running.id, "cancelled"));
  assert.equal(snapshot().dispatches[0].awaitingInput, undefined);
  assert.equal(status(snapshot(), running.taskId), "cancelled");
  const pending = snapshot().tasks.find((row) => row.status === "ready");
  await apply({ type: "cancelTask", taskId: pending.id });
  await assert.rejects(apply({ type: "start", taskId: pending.id }));
  await other.mutate("project", "other", {
    type: "createRun",
    id: "run",
    title: "Other",
  });
  await other.mutate("project", "other", task("other"));
  await assert.rejects(
    other.mutate("project", "other", {
      type: "start",
      taskId: "other",
      id: running.id,
    }),
    /already assigned/,
  );
});

test("parallel tasks, dependency joins and multiple decisions survive restarts", async (t) => {
  const { apply, open, snapshot } = await fixture(t);
  await Promise.all([apply(task("a")), apply(task("b"))]);
  await apply(task("c", ["a", "b"]));
  await apply({
    type: "openGate",
    taskId: "c",
    id: "gate1",
    question: "Publish the result?",
  });
  await apply({
    type: "openGate",
    taskId: "c",
    id: "gate2",
    question: "Ready for review?",
  });
  await apply({ type: "resolveGate", gateId: "gate1", resolution: "Yes" });
  const a = attempt(await apply({ type: "start", taskId: "a" }), "a");
  const b = attempt(await apply({ type: "start", taskId: "b" }), "b");
  await apply(report(a));
  assert.equal(status(snapshot(), "c"), "blocked");
  await apply({ type: "resolveGate", gateId: "gate2", resolution: "Yes" });
  assert.equal(status(snapshot(), "c"), "pending");
  await apply(report(b));
  assert.equal(status(snapshot(), "c"), "ready");
  const resumed = await open();
  assert.deepEqual(resumed.listScopes(), [
    { projectId: "project", sessionId: "coordinator" },
  ]);
  assert.deepEqual(resumed.snapshot("project", "coordinator"), snapshot());
});

test("a stale attempt cannot finish a retry, and unknown liveness does not release the assignment", async (t) => {
  const { apply, open, snapshot } = await fixture(t);
  await apply(task("a"));
  await apply(task("b", ["a"]));
  const a = attempt(await apply({ type: "start", taskId: "a" }), "a");
  await apply({
    type: "unknown",
    dispatchId: a,
    body: "Connection interrupted",
  });
  await apply({
    type: "bind",
    dispatchId: a,
    binding: { sessionId: "prepared-worker" },
  });
  const unknownState = snapshot();
  assert.equal(unknownState.dispatches[0].status, "unknown");
  await apply({
    type: "bind",
    dispatchId: a,
    binding: { sessionId: "prepared-worker" },
  });
  await apply({
    type: "unknown",
    dispatchId: a,
    body: "Connection interrupted",
  });
  assert.deepEqual(snapshot(), unknownState);
  await assert.rejects(apply({ type: "retry", taskId: "a" }));
  assert.equal(
    (await open()).snapshot("project", "coordinator").dispatches[0].status,
    "unknown",
  );
  await apply(report(a, "failed"));
  assert.equal(status(snapshot(), "b"), "blocked");
  const next = attempt(await apply({ type: "retry", taskId: "a" }), "a");
  assert.notEqual(a, next);
  assert.equal(status(snapshot(), "b"), "pending");
  for (const old of [
    report(a),
    { type: "ask", dispatchId: a, body: "Help?" },
    { type: "bind", dispatchId: a, binding: { sessionId: "late" } },
  ]) {
    await assert.rejects(apply(old), /replaced/);
  }
  await apply(report(next));
  const after = snapshot();
  await apply(report(next));
  assert.deepEqual(snapshot(), after);
  assert.equal(status(after, "b"), "ready");
});

test("concurrent callers share a claim and durable receipts, including after reopen", async (t) => {
  const { apply, open, store, snapshot } = await fixture(t);
  const other = await open();
  await apply(task("a"));
  const make = { type: "start", taskId: "a", requestId: "request-start" };
  const [one, two] = await Promise.all([
    apply(make),
    other.mutate("project", "coordinator", make),
  ]);
  assert.deepEqual(one, two);
  assert.equal(snapshot().dispatches.length, 1);
  await assert.rejects(
    apply({ type: "start", taskId: "a", requestId: "second-command" }),
  );
  const first = attempt(one, "a");
  const notifications = [];
  store.subscribe((projectId, sessionId) =>
    notifications.push({ projectId, sessionId }),
  );
  await apply({
    type: "bind",
    dispatchId: first,
    binding: { sessionId: "worker", worktreeId: "tree", runId: "child" },
  });
  const ask = {
    type: "ask",
    dispatchId: first,
    id: "peer-question",
    body: "Which branch?",
    requestId: "peer-ask",
  };
  await apply(ask);
  await apply({
    requestId: ask.requestId,
    body: ask.body,
    id: ask.id,
    dispatchId: first,
    type: "ask",
  });
  await assert.rejects(
    apply({ ...ask, body: "Which version?" }),
    /another operation/,
  );
  const answer = {
    type: "answer",
    messageId: ask.id,
    id: "reply-1",
    body: "main",
    requestId: "answer-once",
  };
  await apply(answer);
  const restarted = await open();
  await restarted.mutate("project", "coordinator", answer);
  assert.equal(notifications.length, 3);
  assert.equal(
    restarted.findDispatchBySession("project", "worker").dispatch.id,
    first,
  );
  assert.deepEqual(
    snapshot().messages.map(({ id, to, answeredBy, replyTo }) => [
      id,
      to,
      answeredBy,
      replyTo,
    ]),
    [
      ["peer-question", "coordinator", "reply-1", undefined],
      ["reply-1", "worker", undefined, "peer-question"],
    ],
  );
  await apply({ type: "ack", messageId: "reply-1" });
  assert.ok(snapshot().messages[1].readAt);
  assert.equal(snapshot().messages[1].deliveredAt, undefined);
  await apply({ type: "delivered", messageId: "reply-1" });
  assert.ok(snapshot().messages[1].deliveredAt);
});

test("binding identifies the peer or local project and prevents two active owners", async (t) => {
  const { apply, store, snapshot } = await fixture(t);
  const target = {
    kind: "peer",
    peerId: "workstation",
    worktree: "new",
    mode: "terminal",
    roleId: "reviewer",
  };
  for (const [id, options] of [
    ["a", {}],
    ["b", {}],
    ["c", { target }],
  ]) {
    await apply(task(id, [], options));
    await apply({ type: "start", taskId: id, id: `dispatch-${id}` });
  }
  await assert.rejects(
    apply({ type: "peerStatus", dispatchId: "dispatch-a", status: "ready" }),
  );
  const remote = await apply({
    type: "peerStatus",
    dispatchId: "dispatch-c",
    status: "ready",
  });
  assert.deepEqual(
    await apply({
      type: "peerStatus",
      dispatchId: "dispatch-c",
      status: "ready",
    }),
    remote,
  );
  assert.equal(
    remote.dispatches.find((row) => row.id === "dispatch-c").peerStatus,
    "ready",
  );
  const binding = { projectId: "checkout", sessionId: "worker" };
  await apply({ type: "bind", dispatchId: "dispatch-a", binding });
  const before = snapshot();
  await assert.rejects(
    apply({ type: "bind", dispatchId: "dispatch-b", binding }),
    /owns/,
  );
  assert.deepEqual(snapshot(), before);
  await assert.rejects(
    apply({
      type: "bind",
      dispatchId: "dispatch-c",
      binding: { ...binding, peerId: "other" },
    }),
  );
  await apply({
    type: "bind",
    dispatchId: "dispatch-c",
    binding: {
      ...binding,
      peerId: "workstation",
      terminalId: "pty",
      ref: "remote-job",
    },
  });
  assert.equal(
    store.findDispatchBySession("checkout", "worker", "workstation").task.id,
    "c",
  );
  assert.equal(store.findDispatchBySession("checkout", "worker").task.id, "a");
  await apply(report("dispatch-a", "cancelled"));
  await apply({ type: "bind", dispatchId: "dispatch-b", binding });
  assert.equal(store.findDispatchBySession("checkout", "worker").task.id, "b");
});

test("invalid graphs are rejected atomically and cancellation preserves remote provenance", async (t) => {
  const { apply, snapshot } = await fixture(t);
  const source = { grantId: "paired", dispatchId: "remote-worker" };
  await apply(task("a", [], { source }));
  await apply(task("b", ["a"]));
  await apply({ type: "createRun", id: "other", title: "Another run" });
  const before = snapshot();
  for (const invalid of [
    task("c", ["a", "a"]),
    task("c", ["c"]),
    task("c", ["missing"]),
    task("c", ["a"], { runId: "other" }),
  ]) {
    await assert.rejects(apply(invalid));
  }
  assert.deepEqual(snapshot(), before);
  await apply({ type: "cancelTask", taskId: "a", body: "Withdrawn by sender" });
  assert.equal(status(snapshot(), "b"), "blocked");
  assert.deepEqual(snapshot().tasks[0].source, source);
  await apply({ type: "retry", taskId: "a" });
  assert.equal(status(snapshot(), "b"), "pending");
});
