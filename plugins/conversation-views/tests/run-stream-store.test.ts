import { afterEach, expect, it, vi } from "vitest";
import type {
  ChatMessage,
  RunEvent,
  RunId,
  RunSnapshot,
  SessionId,
} from "@yomni/contracts";
import {
  connectRunStreams,
  emptyStream,
  RunStreamStore,
} from "../ui/features/chat/run-stream-store";
import { RunLiveState } from "../../runs/src/run-live-state";

afterEach(() => vi.useRealTimers());
const ids = { sessionId: "session" as SessionId, runId: "run" as RunId };
const other = { sessionId: "other" as SessionId, runId: "other-run" as RunId };
const step: ChatMessage = {
  id: "assistant-step",
  role: "assistant",
  content: "Committed step",
  createdAt: "2026-10-26T00:00:00Z",
};
const snapshot: RunSnapshot = {
  ...ids,
  version: 1,
  projectId: "project",
  status: "running",
  phase: "model",
  startedAt: "2026-10-26T00:00:00Z",
  updatedAt: "2026-10-26T00:00:00Z",
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function harness(
  refresh = vi.fn(async () => {}),
  snapshots: Promise<readonly RunSnapshot[]> = Promise.resolve([]),
  sessionId?: string,
) {
  const store = new RunStreamStore();
  let listener!: (event: RunEvent) => void;
  const disconnected = vi.fn();
  const dispose = connectRunStreams(
    store,
    {
      list: () => snapshots,
      onEvent: (fn) => {
        listener = fn;
        return disconnected;
      },
    },
    refresh,
    sessionId,
  );
  return {
    store,
    emit: (event: RunEvent) => listener(event),
    dispose,
    disconnected,
  };
}

it("restores a live summary and partial command output from a reconnect snapshot", () => {
  const live = new RunLiveState();
  live.begin(snapshot);
  const activity = {
    ...step,
    content: "",
    thinking: "Inspecting",
    activityOrder: 0,
  };
  const call = {
    id: "cmd",
    name: "cli.commandExecution",
    input: {},
    activityOrder: 1,
  };
  live.apply({ type: "model.activity", ...ids, message: activity });
  live.apply({ type: "tool.started", ...ids, name: call.name, call });
  live.apply({
    type: "tool.output.delta",
    ...ids,
    toolCallId: call.id,
    delta: "first\r\n",
  });
  const store = new RunStreamStore();
  store.restore([live.read(ids.sessionId, ids.runId)!]);
  expect(store.getSession(ids.sessionId).activityMessages).toEqual([activity]);
  expect(store.getSession(ids.sessionId).toolCalls[0]?.outputPreview).toBe(
    "first\r\n",
  );
  store.accept(
    live.apply({
      type: "run.step.saved",
      ...ids,
      preserveDraft: true,
      messages: [activity],
    }),
  );
  expect(store.getSession(ids.sessionId).activityMessages).toEqual([]);
  expect(store.getSession(ids.sessionId).toolCalls[0]?.outputPreview).toBe(
    "first\r\n",
  );
});

it.each(["completed", "cancelled", "failed"] as const)(
  "settles a previous live run from a %s snapshot when its covered terminal event is filtered on reconnect",
  async (status) => {
    const listed = deferred<readonly RunSnapshot[]>();
    const refreshed = deferred<void>();
    const refresh = vi.fn(() => refreshed.promise);
    const h = harness(refresh, listed.promise);
    h.store.accept({ type: "run.started", ...ids });
    h.store.accept({ type: "run.step.saved", ...ids, messages: [step] });
    h.emit({
      type:
        status === "completed"
          ? "run.completed"
          : status === "cancelled"
            ? "run.cancelled"
            : "run.failed",
      ...ids,
      message: status === "completed" ? step : "provider failed",
      eventSequence: 2,
    } as RunEvent);
    listed.resolve([
      {
        ...snapshot,
        status,
        eventSequence: 2,
        ...(status === "failed" ? { error: "provider failed" } : {}),
      },
    ]);
    await Promise.resolve();
    expect(h.store.getSession(ids.sessionId)).toMatchObject({
      runId: null,
      outcome: status,
      savedMessages: [step],
    });
    expect(h.store.getRunning().has(ids.sessionId)).toBe(false);
    expect(refresh).toHaveBeenCalledOnce();
    refreshed.resolve();
    await Promise.resolve();
    expect(h.store.getSession(ids.sessionId).savedMessages).toBeUndefined();
    h.dispose();
  },
);

it("does not let an older run's terminal snapshot clear a newer active run", () => {
  const store = new RunStreamStore();
  const newer = "new-run" as RunId;
  store.accept({ type: "run.started", ...ids, runId: newer });
  const current = store.getSession(ids.sessionId);
  store.restore([{ ...snapshot, status: "cancelled" }]);
  expect(store.getSession(ids.sessionId)).toBe(current);
  expect(store.getRunning().has(ids.sessionId)).toBe(true);
});

it("rejects an older same-run snapshot and covered deltas before batching replayed text", async () => {
  vi.useFakeTimers();
  const store = new RunStreamStore();
  store.restore([{ ...snapshot, eventSequence: 10, content: "A" }]);
  store.accept({
    type: "model.text.delta",
    ...ids,
    delta: "B",
    eventSequence: 11,
  });
  const listed = deferred<readonly RunSnapshot[]>();
  let emit!: (event: RunEvent) => void;
  const off = connectRunStreams(
    store,
    {
      list: () => listed.promise,
      onEvent: (listener) => {
        emit = listener;
        return () => {};
      },
    },
    async () => {},
  );
  emit({ type: "model.text.delta", ...ids, delta: "B", eventSequence: 11 });
  emit({ type: "model.text.delta", ...ids, delta: "C", eventSequence: 12 });
  listed.resolve([{ ...snapshot, eventSequence: 10, content: "A" }]);
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(32);
  expect(store.getSession(ids.sessionId).content).toBe("ABC");
  store.restore([
    { ...snapshot, eventSequence: 13, content: "", toolCalls: [] },
  ]);
  expect(store.getSession(ids.sessionId).content).toBe("");
  expect(store.getSession(ids.sessionId).toolCalls).toEqual([]);
  off();
});

it("restores the production preview projection and accepts its subsequent formal call and step reset", () => {
  const live = new RunLiveState();
  const store = new RunStreamStore();
  live.begin(snapshot);
  const oldSnapshot = live.read(ids.sessionId, ids.runId)!;
  live.apply({
    type: "tool.input.delta",
    ...ids,
    toolCallId: "call",
    name: "write",
    deltaLength: 4,
    preview: { path: "stream.txt", text: "live" },
  });
  store.restore(live.merge([snapshot]));
  expect(store.getSession(ids.sessionId).toolCalls[0]!.input).toEqual({
    __streamingPreview: { path: "stream.txt", text: "live" },
  });
  const current = store.getSession(ids.sessionId);
  store.restore([oldSnapshot]);
  expect(store.getSession(ids.sessionId)).toBe(current);
  const call = {
    id: "call",
    name: "write",
    input: { path: "stream.txt", content: "complete" },
  };
  live.apply({ type: "tool.started", ...ids, name: "write", call });
  store.restore(live.merge([snapshot]));
  expect(store.getSession(ids.sessionId).toolCalls).toEqual([call]);
  live.apply({ type: "run.step.saved", ...ids, messages: [step] });
  store.restore(live.merge([snapshot]));
  expect(store.getSession(ids.sessionId).toolCalls).toEqual([]);
});

it("isolates 100,000 body updates from app chrome and other session subscribers", async () => {
  const store = new RunStreamStore();
  store.accept({ type: "run.started", ...ids });
  store.accept({ type: "run.started", ...other });
  await Promise.resolve();
  const active = store.getRunning();
  const session = vi.fn();
  const background = vi.fn();
  const untouched = vi.fn();
  const chrome = vi.fn();
  store.subscribe(ids.sessionId, session);
  store.subscribe(other.sessionId, background);
  store.subscribe("not-streaming", untouched);
  store.subscribeRunning(chrome);
  for (let index = 0; index < 100_000; index++)
    store.accept({
      type: index % 2 ? "model.text.delta" : "model.thinking.delta",
      ...(index % 2 ? ids : other),
      delta: index % 2 ? "t" : "r",
    });
  await Promise.resolve();
  expect(store.getSession(ids.sessionId).content).toBe("t".repeat(50_000));
  expect(store.getSession(other.sessionId).thinking).toBe("r".repeat(50_000));
  expect(store.getSession(ids.sessionId).thinking).toBe("");
  expect(store.getSession(other.sessionId).content).toBe("");
  expect(store.getRunning()).toBe(active);
  expect(session).toHaveBeenCalledTimes(1);
  expect(background).toHaveBeenCalledTimes(1);
  expect(untouched).not.toHaveBeenCalled();
  expect(chrome).not.toHaveBeenCalled();
  store.accept({ type: "run.completed", message: step, ...other });
  await Promise.resolve();
  expect(store.getRunning()).toEqual(new Set([ids.sessionId]));
  expect(chrome).toHaveBeenCalledTimes(1);
  expect(session).toHaveBeenCalledTimes(1);
});

it("keeps snapshots stable between changes and releases unsubscribed listeners", async () => {
  const store = new RunStreamStore();
  expect(store.getSession("missing")).toBe(emptyStream);
  expect(store.getAll()).toBe(store.getAll());
  const listener = vi.fn();
  const off = store.subscribe(ids.sessionId, listener);
  const offAll = store.subscribeAll(listener);
  store.accept({ type: "run.started", ...ids });
  off();
  offAll();
  await Promise.resolve();
  expect(listener).not.toHaveBeenCalled();
  const state = store.getSession(ids.sessionId);
  store.accept({
    type: "run.input.wait",
    ...ids,
    waiting: true,
    toolCallId: "q",
  });
  expect(store.getSession(ids.sessionId)).toBe(state);
  expect(store.getAll()[ids.sessionId]).toBe(state);
});

it("restores a scoped active snapshot and replays only later deltas once", async () => {
  vi.useFakeTimers();
  const list = deferred<readonly RunSnapshot[]>();
  const refresh = vi.fn(async () => {});
  const h = harness(refresh, list.promise, ids.sessionId);
  h.emit({
    type: "model.thinking.delta",
    ...ids,
    delta: "already",
    eventSequence: 2,
  });
  h.emit({
    type: "model.thinking.delta",
    ...ids,
    delta: " next",
    eventSequence: 3,
  });
  h.emit({
    type: "model.text.delta",
    ...other,
    delta: "in another chat",
    eventSequence: 4,
  });
  list.resolve([
    { ...snapshot, thinking: "already", eventSequence: 2, status: "paused" },
    { ...snapshot, ...other, thinking: "background" },
  ]);
  await Promise.resolve();
  vi.advanceTimersByTime(32);
  expect(h.store.getSession(ids.sessionId)).toMatchObject({
    runId: ids.runId,
    thinking: "already next",
    startedAt: Date.parse(snapshot.startedAt),
  });
  expect(h.store.getSession(other.sessionId)).toBe(emptyStream);
  expect(refresh).toHaveBeenCalledTimes(1);
  h.dispose();
});

it("flushes buffered text before phase, saved-step and tool boundaries", async () => {
  vi.useFakeTimers();
  const h = harness();
  await Promise.resolve();
  h.emit({ type: "run.started", ...ids });
  h.emit({ type: "model.thinking.delta", ...ids, delta: "complete reason" });
  h.emit({ type: "model.message.phase", ...ids, phase: "commentary" });
  expect(h.store.getSession(ids.sessionId)).toMatchObject({
    thinking: "complete reason",
    messagePhase: "commentary",
  });
  h.emit({ type: "model.text.delta", ...ids, delta: "draft" });
  h.emit({
    type: "tool.started",
    ...ids,
    name: "read",
    call: { id: "c", name: "read", input: {} },
  });
  h.emit({
    type: "tool.progress",
    ...ids,
    toolCallId: "c",
    message: "reading",
  });
  const result: ChatMessage = {
    ...step,
    id: "tool",
    role: "tool",
    toolCallId: "c",
  };
  h.emit({ type: "tool.finished", ...ids, message: result });
  expect(h.store.getSession(ids.sessionId).toolResults.get("c")).toBe(result);
  expect(h.store.getSession(ids.sessionId).toolProgress.size).toBe(0);
  h.emit({
    type: "run.step.saved",
    ...ids,
    preserveDraft: true,
    messages: [{ ...step, toolCalls: [{ id: "c", name: "read", input: {} }] }],
  });
  expect(h.store.getSession(ids.sessionId)).toMatchObject({
    content: "draft",
    thinking: "complete reason",
    toolCalls: [],
  });
  h.emit({ type: "run.step.saved", ...ids, messages: [step] });
  expect(h.store.getSession(ids.sessionId)).toMatchObject({
    content: "",
    thinking: "",
    savedMessages: [expect.objectContaining({ id: step.id }), step],
  });
  h.dispose();
});

it("ignores older runs without refreshing or changing the current body", async () => {
  const refresh = vi.fn(async () => {});
  const h = harness(refresh);
  await Promise.resolve();
  h.emit({ type: "run.started", ...ids });
  const current = h.store.getSession(ids.sessionId);
  h.emit({ type: "run.failed", ...ids, runId: other.runId, message: "stale" });
  expect(h.store.getSession(ids.sessionId)).toBe(current);
  expect(refresh).not.toHaveBeenCalled();
  h.dispose();
});

it("does not erase a newer completed run when an older refresh resolves", async () => {
  const first = deferred<void>();
  const second = deferred<void>();
  const refresh = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise);
  const h = harness(refresh);
  await Promise.resolve();
  h.emit({ type: "run.started", ...ids });
  h.emit({ type: "run.completed", message: step, ...ids });
  h.emit({ type: "run.started", ...ids, runId: other.runId });
  h.emit({
    type: "run.step.saved",
    ...ids,
    runId: other.runId,
    messages: [step],
  });
  h.emit({
    type: "run.failed",
    ...ids,
    runId: other.runId,
    message: "new failure",
  });
  first.resolve();
  await Promise.resolve();
  expect(h.store.getSession(ids.sessionId)).toMatchObject({
    outcome: "failed",
    error: "new failure",
    savedMessages: [step],
  });
  second.reject(new Error("History unavailable"));
  await Promise.resolve();
  await Promise.resolve();
  expect(h.store.getSession(ids.sessionId).savedMessages).toEqual([step]);
  h.dispose();
});

it("clears committed stream evidence only after history refresh succeeds", async () => {
  const done = deferred<void>();
  const h = harness(vi.fn(() => done.promise));
  await Promise.resolve();
  h.emit({ type: "run.started", ...ids });
  h.emit({ type: "run.step.saved", ...ids, messages: [step] });
  h.emit({ type: "run.completed", message: step, ...ids });
  expect(h.store.getSession(ids.sessionId).savedMessages).toEqual([step]);
  done.resolve();
  await Promise.resolve();
  expect(h.store.getSession(ids.sessionId)).toEqual({
    ...emptyStream,
    outcome: "completed",
  });
  h.dispose();
});

it("disconnects cleanly without delivering buffered deltas or late refresh writes", async () => {
  vi.useFakeTimers();
  const done = deferred<void>();
  const h = harness(vi.fn(() => done.promise));
  await Promise.resolve();
  h.emit({ type: "run.started", ...ids });
  h.emit({ type: "run.step.saved", ...ids, messages: [step] });
  h.emit({ type: "run.completed", message: step, ...ids });
  h.emit({ type: "model.text.delta", ...ids, delta: "pending" });
  const terminal = h.store.getSession(ids.sessionId);
  h.dispose();
  done.resolve();
  await Promise.resolve();
  vi.runAllTimers();
  expect(h.store.getSession(ids.sessionId)).toBe(terminal);
  expect(h.disconnected).toHaveBeenCalledOnce();
});
