import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, RunId, SessionId } from "@yomni/contracts";
import {
  RunCheckpointService,
  TerminalPersistenceError,
} from "../src/run-checkpoint-service";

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

  it("retries a stopped run if its completed delegation reports cannot be read", async () => {
    const { service, conversations } = harness();
    const reports: readonly ChatMessage[] = [
      {
        id: "completed-report",
        role: "user",
        content: "Report",
        createdAt: "",
      },
    ];
    const loadDelegationReports = vi.fn(async () => reports);
    loadDelegationReports.mockRejectedValueOnce(new Error("read unavailable"));
    await expect(
      service.persistTerminal(sessionId, {
        projectId: "project",
        runId,
        status: "cancelled",
        loadDelegationReports,
      }),
    ).rejects.toBeInstanceOf(TerminalPersistenceError);
    expect(conversations.finishRun).not.toHaveBeenCalled();
    expect(service.hasPending(sessionId)).toBe(true);

    await service.reconcileTerminal(sessionId, "project");
    expect(conversations.finishRun).toHaveBeenCalledExactlyOnceWith(
      sessionId,
      "project",
      runId,
      "cancelled",
      undefined,
      undefined,
      undefined,
      reports,
    );
    expect(service.hasPending(sessionId)).toBe(false);
  });
});
