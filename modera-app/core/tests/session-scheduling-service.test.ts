import { describe, expect, it, vi } from "vitest";
import type { RunId, SessionId, ToolContext } from "@modera/contracts";
import { HostError } from "../apps/desktop/src/main/infrastructure/host-error";
import { SessionSchedulingService } from "../apps/desktop/src/main/services/session-scheduling-service";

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
  const active = new Map<
    RunId,
    { projectId: string; sessionId: SessionId; selection: typeof selection }
  >();
  const starting = new Map<SessionId, symbol>();
  const service = new SessionSchedulingService(
    conversations as never,
    active,
    starting,
  );
  return { service, conversation, conversations, active, starting };
}

describe("SessionSchedulingService", () => {
  it("separates active, terminal and unknown run outcomes from session busy state", async () => {
    const { service, active, starting } = harness();
    expect(await service.inspect(target, runId)).toEqual({
      busy: false,
      outcome: "completed",
    });
    expect(await service.inspect(target, "another")).toEqual({
      busy: false,
      outcome: "unknown",
    });
    starting.set(sessionId, Symbol());
    expect(await service.inspect(target)).toEqual({
      busy: true,
      outcome: "unknown",
    });
    starting.clear();
    active.set(runId, target);
    expect(await service.inspect(target, runId)).toEqual({
      busy: true,
      outcome: "running",
    });
  });

  it("captures only the current live scope and classifies a mismatch", async () => {
    const { service, active } = harness();
    active.set(runId, target);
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
