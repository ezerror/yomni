import { it, expect } from "vitest";
import type { RunSnapshot, SessionId, RunId } from "@anypal/contracts";
import { RunLiveState } from "../src/run-live-state";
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

it("includes streamed previews at their cursor and replaces them with formal tool arguments", () => {
  const live = new RunLiveState();
  const ids = { sessionId: snapshot.sessionId, runId: snapshot.runId };
  live.begin(snapshot);
  const preview = { path: "stream.txt", text: "first", added: 1, removed: 0 };
  const event = live.apply({
    type: "tool.input.delta",
    ...ids,
    toolCallId: "call",
    name: "write",
    deltaLength: 5,
    preview,
  });
  const projected = live.read(ids.sessionId, ids.runId)!;
  expect(projected.eventSequence).toBe(event.eventSequence);
  expect(projected.toolCalls).toEqual([
    {
      id: "call",
      name: "write",
      title: "write",
      input: { __streamingPreview: preview },
    },
  ]);
  live.apply({
    type: "tool.input.delta",
    ...ids,
    toolCallId: "call",
    name: "write",
    deltaLength: 1,
  });
  expect(live.read(ids.sessionId, ids.runId)!.toolCalls![0]!.input).toEqual({
    __streamingPreview: preview,
  });
  const call = {
    id: "call",
    name: "write",
    input: { path: "stream.txt", content: "complete" },
  };
  live.apply({ type: "tool.started", ...ids, name: "write", call });
  expect(live.read(ids.sessionId, ids.runId)!.toolCalls).toEqual([call]);
  live.apply({ type: "run.step.saved", ...ids, messages: [] });
  expect(live.read(ids.sessionId, ids.runId)!.toolCalls).toEqual([]);
});

it.each(["run.completed", "run.cancelled", "run.failed"] as const)(
  "clears previews on explicit reset and %s without retaining the previous model step",
  (type) => {
    const live = new RunLiveState();
    const ids = { sessionId: snapshot.sessionId, runId: snapshot.runId };
    live.begin(snapshot);
    const delta = {
      type: "tool.input.delta" as const,
      ...ids,
      toolCallId: "call",
      name: "write",
      deltaLength: 1,
      preview: { path: "stream.txt" },
    };
    live.apply(delta);
    live.apply({ ...delta, reset: true });
    expect(live.read(ids.sessionId, ids.runId)!.toolCalls).toEqual([]);
    live.apply(delta);
    live.apply({
      type,
      ...ids,
      message:
        type === "run.completed"
          ? { id: "done", role: "assistant", content: "Done", createdAt: "" }
          : "failure",
    } as import("@anypal/contracts").RunEvent);
    expect(live.read(ids.sessionId, ids.runId)!.toolCalls).toEqual([]);
  },
);
