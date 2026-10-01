import { describe, expect, it, vi } from "vitest";
import type { RunId, SessionId, ToolContext } from "@modera/contracts";
import { HostError } from "../apps/desktop/src/main/infrastructure/host-error";
import { SessionSchedulingService } from "../apps/desktop/src/main/services/session-scheduling-service";
import { RunRegistry } from "../apps/desktop/src/main/services/run-registry";

const sessionId = "session" as SessionId;
const runId = "run" as RunId;
const selection = {
  profileId: "profile",
  model: "model",
  reasoningEffort: "medium" as const,
};
const target = { projectId: "project", sessionId, selection };

function harness() {
  const conversation = {
    projectId: "project",
    run: { runId, status: "completed" },
  };
  const conversations = { get: vi.fn(async () => conversation) };
  const registry = new RunRegistry();
  const service = new SessionSchedulingService(
    conversations as never,
    registry,
  );
  const activate = () =>
    registry.activate(runId, {
      ...target,
      external: false,
      profileId: selection.profileId,
      model: selection.model,
      acceptingInput: true,
      controller: new AbortController(),
    });
  return { service, conversation, conversations, registry, activate };
}

describe("SessionSchedulingService", () => {
  it("separates active, terminal and unknown run outcomes from session busy state", async () => {
    const { service, registry, activate } = harness();
    expect(await service.inspect(target, runId)).toEqual({
      busy: false,
      outcome: "completed",
    });
    expect(await service.inspect(target, "another")).toEqual({
      busy: false,
      outcome: "unknown",
    });
    const token = registry.reserve(sessionId, "test")!;
    expect(await service.inspect(target)).toEqual({
      busy: true,
      outcome: "unknown",
    });
    registry.release(sessionId, token);
    activate();
    expect(await service.inspect(target, runId)).toEqual({
      busy: true,
      outcome: "running",
    });
  });

  it("captures only the current live scope and classifies a mismatch", async () => {
    const { service, activate } = harness();
    activate();
    const context = {
      projectId: "project",
      sessionId,
      runId,
      signal: new AbortController().signal,
    } as ToolContext;
    expect(service.capture(context)).toEqual(target);
    expect(service.capture(context).selection).not.toBe(selection);
    const failure = await service
      .inspect({ ...target, projectId: "other" })
      .catch((error) => error);
    expect(failure).toBeInstanceOf(HostError);
    expect(failure).toMatchObject({
      code: "NOT_FOUND",
      source: "session-scheduling",
    });
    expect(() => service.capture({ ...context, projectId: "other" })).toThrow(
      "Scheduling requires the current live conversation",
    );
  });
});
