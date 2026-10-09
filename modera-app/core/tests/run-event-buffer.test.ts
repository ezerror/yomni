import { afterEach, expect, it, vi } from "vitest";
import type { RunEvent, RunId, SessionId } from "@modera/contracts";
import { bufferRunEvents } from "../apps/desktop/src/renderer/src/features/chat/run-event-buffer";
afterEach(() => vi.useRealTimers());
const delta = (value: string, sessionId = "session") =>
  ({
    type: "model.text.delta",
    sessionId,
    runId: "run",
    delta: value,
  }) as RunEvent;
it("coalesces bursts without losing text and flushes before checkpoints", () => {
  vi.useFakeTimers();
  const delivered: RunEvent[] = [];
  const buffer = bufferRunEvents((event) => delivered.push(event));
  for (let index = 0; index < 250; index++) buffer.push(delta("x"));
  expect(delivered).toHaveLength(0);
  vi.advanceTimersByTime(32);
  expect(delivered).toEqual([delta("x".repeat(250))]);
  buffer.push(delta("tail"));
  const saved = {
    type: "run.step.saved",
    sessionId: "session" as SessionId,
    runId: "run" as RunId,
    messages: [],
  } as RunEvent;
  buffer.push(saved);
  expect(delivered.slice(-2)).toEqual([delta("tail"), saved]);
});
it("keeps session/phase boundaries and drops pending events when disposed", () => {
  vi.useFakeTimers();
  const delivered: RunEvent[] = [];
  const buffer = bufferRunEvents((event) => delivered.push(event));
  buffer.push(delta("a"));
  buffer.push(delta("b", "other"));
  buffer.push({
    type: "model.thinking.delta",
    sessionId: "session",
    runId: "run",
    delta: "reason",
  } as RunEvent);
  vi.advanceTimersByTime(32);
  expect(delivered).toHaveLength(3);
  buffer.push(delta("discard"));
  buffer.dispose();
  vi.runAllTimers();
  expect(delivered).toHaveLength(3);
});
