import { it, expect } from "vitest";
import type {
  RunEvent,
  RunSnapshot,
  SessionId,
  RunId,
} from "@anypal/contracts";
import { subscribeRuns } from "../src/frontend/features/chat/run-subscription";
const snapshot: RunSnapshot = {
  version: 1,
  sessionId: "s" as SessionId,
  runId: "r" as RunId,
  projectId: "p",
  status: "running",
  phase: "model",
  startedAt: "2026-09-12T00:00:00Z",
  updatedAt: "2026-09-12T00:00:00Z",
};
it("merges a host snapshot with buffered events without dropping identity or duplicating text", async () => {
  let listener!: (event: RunEvent) => void;
  let resolve!: (items: readonly RunSnapshot[]) => void;
  let state: RunSnapshot | undefined;
  const delivered: RunEvent[] = [];
  const off = subscribeRuns(
    {
      onEvent: (fn) => {
        listener = fn;
        return () => {};
      },
      list: () => new Promise((r) => (resolve = r)),
    },
    (items) => (state = items[0]),
    (event) => delivered.push(event),
  );
  listener({
    type: "model.text.delta",
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    delta: "first",
    eventSequence: 1,
  });
  const atRead = [{ ...snapshot, content: "first", eventSequence: 1 }];
  listener({
    type: "run.compaction",
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    state: "running",
    eventSequence: 2,
  });
  resolve(atRead);
  await Promise.resolve();
  expect(state).toMatchObject({ runId: "r", content: "first" });
  expect(delivered.map((event) => event.type)).toEqual(["run.compaction"]);
  off();
});

it("does not resurrect a completed task from an older list result", async () => {
  let listener!: (event: RunEvent) => void;
  let resolve!: (items: readonly RunSnapshot[]) => void;
  let status = "";
  const off = subscribeRuns(
    {
      onEvent: (fn) => {
        listener = fn;
        return () => {};
      },
      list: () => new Promise((r) => (resolve = r)),
    },
    (items) => (status = items[0]!.status),
    (event) => (status = event.type),
  );
  listener({
    type: "run.cancelled",
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    eventSequence: 2,
  });
  resolve([{ ...snapshot, eventSequence: 1 }]);
  await Promise.resolve();
  expect(status).toBe("run.cancelled");
  off();
});

it("keeps concurrent window subscriptions independent across reload races", async () => {
  const listeners = new Set<(event: RunEvent) => void>();
  const listResolvers: Array<(items: readonly RunSnapshot[]) => void> = [];
  const api = {
    onEvent(callback: (event: RunEvent) => void) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    list: () =>
      new Promise<readonly RunSnapshot[]>((resolve) =>
        listResolvers.push(resolve),
      ),
  };
  const states: RunSnapshot[][] = [[], []];
  const events: RunEvent[][] = [[], []];
  const subscriptions = states.map((_, index) =>
    subscribeRuns(
      api,
      (items) => states[index]!.push(...items),
      (event) => events[index]!.push(event),
    ),
  );

  const first: RunEvent = {
    type: "model.text.delta",
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    delta: "once",
    eventSequence: 1,
  };
  for (const listener of listeners) listener(first);
  const atRead = [{ ...snapshot, content: "once", eventSequence: 1 }];
  listResolvers[0]!(atRead);
  await Promise.resolve();

  const completed: RunEvent = {
    type: "run.completed",
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    message: {
      id: "answer",
      role: "assistant",
      content: "once",
      createdAt: "2026-09-12T00:00:01Z",
    },
    eventSequence: 2,
  };
  for (const listener of listeners) listener(completed);
  listResolvers[1]!([
    { ...snapshot, status: "completed", content: "", eventSequence: 2 },
  ]);
  await Promise.resolve();

  expect(states[0]![0]).toMatchObject({ content: "once", status: "running" });
  expect(events[0]!.map((event) => event.type)).toEqual(["run.completed"]);
  expect(states[1]![0]).toMatchObject({ status: "completed", content: "" });
  expect(events[1]).toEqual([]);
  expect(first.eventSequence).toBeLessThan(completed.eventSequence!);
  subscriptions.forEach((off) => off());
  expect(listeners.size).toBe(0);
});
