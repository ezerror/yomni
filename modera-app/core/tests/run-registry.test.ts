import { describe, expect, it } from "vitest";
import type { RunId, SessionId } from "@modera/contracts";
import { RunRegistry } from "../apps/desktop/src/main/services/run-registry";

const sessionId = "session" as SessionId;
const runId = "run" as RunId;

describe("RunRegistry", () => {
  it("serializes session reservations and ignores stale releases", () => {
    const registry = new RunRegistry();
    expect(registry.hasUnsettledWork()).toBe(false);
    const first = registry.reserve(sessionId, "first")!;
    expect(registry.hasUnsettledWork()).toBe(true);
    expect(registry.reserve(sessionId, "second")).toBeUndefined();
    registry.release(sessionId, Symbol("stale"));
    expect(registry.isStarting(sessionId)).toBe(true);
    registry.release(sessionId, first);
    expect(registry.isStarting(sessionId)).toBe(false);
    expect(registry.hasUnsettledWork()).toBe(false);
    expect(registry.reserve(sessionId, "next")).toBeDefined();
  });

  it("tracks an active run, its execution and cancellation by scope", async () => {
    const registry = new RunRegistry();
    const controller = new AbortController();
    registry.activate(runId, {
      sessionId,
      projectId: "project",
      profileId: "profile",
      model: "model",
      selection: {
        profileId: "profile",
        model: "model",
        reasoningEffort: "medium",
      },
      external: false,
      acceptingInput: true,
      controller,
    });
    expect(registry.hasUnsettledWork()).toBe(true);
    const execution = Promise.resolve();
    registry.trackExecution(runId, execution);
    expect(registry.getForSession(sessionId)?.[0]).toBe(runId);
    expect(() =>
      registry.activate("second" as RunId, {
        ...registry.get(runId)!,
        controller: new AbortController(),
      }),
    ).toThrow("当前对话已有任务仍在执行");
    expect(registry.getForSession(sessionId)?.[0]).toBe(runId);
    expect(registry.execution(runId)).toBe(execution);
    registry.cancelSession(sessionId);
    expect(controller.signal.aborted).toBe(true);
    expect(registry.cancel(runId)).toBe(true);
    await execution;
    await Promise.resolve();
    expect(registry.execution(runId)).toBeUndefined();
    registry.deactivate(runId);
    expect(registry.hasActiveSession(sessionId)).toBe(false);
    expect(registry.hasUnsettledWork()).toBe(false);
    expect(registry.cancel(runId)).toBe(false);
  });
});
