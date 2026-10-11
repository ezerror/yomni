import { expect, it } from "vitest";
import type {
  RunEvent,
  RunSnapshot,
  SessionId,
  RunId,
} from "@modera/contracts";
import { RunLiveState } from "../apps/desktop/src/main/services/run-live-state";
import { subscribeRuns } from "../apps/desktop/src/renderer/src/features/chat/run-subscription";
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
it("restores in-flight compaction from a snapshot and publishes completion", () => {
  const live = new RunLiveState();
  live.begin(snapshot);
  for (const state of ["running", "completed"] as const) {
    live.apply({
      type: "run.compaction",
      state,
      runId: snapshot.runId,
      sessionId: snapshot.sessionId,
    });
    expect(live.merge([snapshot])[0]?.compaction).toBe(state);
  }
});
it("merges a host snapshot with buffered events without dropping identity or duplicating text", async () => {
  const live = new RunLiveState();
  live.begin(snapshot);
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
  listener(
    live.apply({
      type: "model.text.delta",
      runId: snapshot.runId,
      sessionId: snapshot.sessionId,
      delta: "first",
    }),
  );
  const atRead = live.merge([snapshot]);
  listener(
    live.apply({
      type: "run.compaction",
      runId: snapshot.runId,
      sessionId: snapshot.sessionId,
      state: "running",
    }),
  );
  resolve(atRead);
  await Promise.resolve();
  expect(state).toMatchObject({ runId: "r", content: "first" });
  expect(delivered.map((event) => event.type)).toEqual(["run.compaction"]);
  off();
});
it("keeps tool state in the active snapshot and clears it after persistence", () => {
  const live = new RunLiveState();
  live.begin(snapshot);
  live.apply({
    type: "tool.started",
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    name: "read",
    call: { id: "c", name: "read", input: {} },
  });
  expect(live.merge([snapshot])[0]?.toolCalls).toHaveLength(1);
  live.apply({
    type: "run.step.saved",
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    messages: [],
  });
  expect(live.merge([snapshot])[0]?.toolCalls).toEqual([]);
});
it("tracks concurrent native input waits and ignores stale run events", () => {
  const live = new RunLiveState();
  live.begin(snapshot);
  const wait = (toolCallId: string, waiting: boolean, runId = snapshot.runId) =>
    live.apply({
      type: "run.input.wait",
      sessionId: snapshot.sessionId,
      runId,
      toolCallId,
      waiting,
    });
  wait("first", true);
  wait("first", true);
  wait("second", true);
  wait("foreign", true, "old-run" as RunId);
  expect(live.merge([snapshot])[0]?.awaitingInput).toEqual(["first", "second"]);
  wait("first", false);
  expect(live.merge([snapshot])[0]?.awaitingInput).toEqual(["second"]);
  live.apply({
    type: "run.cancelled",
    sessionId: snapshot.sessionId,
    runId: snapshot.runId,
  });
  expect(live.merge([snapshot])[0]?.awaitingInput).toEqual([]);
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
  const live = new RunLiveState();
  live.begin(snapshot);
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

  const first = live.apply({
    type: "model.text.delta",
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    delta: "once",
  });
  for (const listener of listeners) listener(first);
  const atRead = live.merge([snapshot]);
  listResolvers[0]!(atRead);
  await Promise.resolve();

  const completed = live.apply({
    type: "run.completed",
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    message: {
      id: "answer",
      role: "assistant",
      content: "once",
      createdAt: "2026-09-12T00:00:01Z",
    },
  });
  for (const listener of listeners) listener(completed);
  listResolvers[1]!(live.merge([snapshot]));
  await Promise.resolve();

  expect(states[0]![0]).toMatchObject({ content: "once", status: "running" });
  expect(events[0]!.map((event) => event.type)).toEqual(["run.completed"]);
  expect(states[1]![0]).toMatchObject({ status: "completed", content: "" });
  expect(events[1]).toEqual([]);
  expect(first.eventSequence).toBeLessThan(completed.eventSequence!);
  subscriptions.forEach((off) => off());
  expect(listeners.size).toBe(0);
});
