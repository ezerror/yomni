import { describe, expect, it, vi } from "vitest";
import type { RunId, SessionId } from "@modera/contracts";
import {
  RunCheckpointService,
  TerminalPersistenceError,
} from "../apps/desktop/src/main/services/run-checkpoint-service";

const sessionId = "session" as SessionId;
const runId = "run" as RunId;

function harness() {
  const conversations = {
    reconcileUnstartedRun: vi.fn(async () => {}),
    finishRun: vi.fn(async () => {}),
  };
  return {
    service: new RunCheckpointService(conversations as never),
    conversations,
  };
}

describe("RunCheckpointService", () => {
  it("retains an uncertain start until its project-scoped reconciliation succeeds", async () => {
    const { service, conversations } = harness();
    service.markStart(sessionId, "project", runId);
    service.clearStart(sessionId, "other" as RunId);
    expect(service.hasPending(sessionId)).toBe(true);
    await expect(service.reconcileStart(sessionId, "other")).rejects.toThrow(
      "对话不属于该项目",
    );
    conversations.reconcileUnstartedRun.mockRejectedValueOnce(
      new Error("disk unavailable"),
    );
    await expect(service.reconcileStart(sessionId, "project")).rejects.toThrow(
      "启动状态仍无法确认",
    );
    expect(service.hasPending(sessionId)).toBe(true);
    await service.reconcileStart(sessionId, "project");
    expect(service.hasPending(sessionId)).toBe(false);
  });

  it("retries a terminal write without losing the pending state", async () => {
    const { service, conversations } = harness();
    conversations.finishRun.mockRejectedValueOnce(
      new Error("disk unavailable"),
    );
    await expect(
      service.persistTerminal(sessionId, {
        projectId: "project",
        runId,
        status: "completed",
      }),
    ).rejects.toBeInstanceOf(TerminalPersistenceError);
    expect(service.hasPending(sessionId)).toBe(true);
    await expect(service.reconcileTerminal(sessionId, "other")).rejects.toThrow(
      "对话不属于该项目",
    );
    await service.reconcileTerminal(sessionId, "project");
    expect(conversations.finishRun).toHaveBeenCalledTimes(2);
    expect(service.hasPending(sessionId)).toBe(false);
  });
});
