import { describe, expect, it, vi } from "vitest";
import { RUN_SAVE_MESSAGES, runSaveIssue } from "@yomni/contracts";
import type { ChatMessage, RunId, SessionId } from "@yomni/contracts";
import {
  RunCheckpointService,
  TerminalPersistenceError,
} from "../src/run-checkpoint-service";
import {
  RunPersistence,
  RunStepPersistenceError,
  runSaveMessage,
  type RunDiagnostics,
} from "../src/run-persistence";

const sessionId = "session" as SessionId;
const runId = "run" as RunId;

function harness(record?: RunDiagnostics) {
  const conversations = {
    reconcileUnstartedRun: vi.fn(async () => {}),
    finishRun: vi.fn(async () => {}),
  };
  return {
    service: new RunCheckpointService(
      conversations as never,
      new RunPersistence(record),
    ),
    conversations,
  };
}

describe("Task save guidance", () => {
  it.each([
    ["EBUSY", "busy"],
    ["ENOSPC", "full"],
    ["EIO", "failed"],
    ["CORRUPT", "failed"],
  ] as const)("maps %s without exposing storage details", (code, reason) => {
    const failure = Object.assign(new Error("private record path"), { code });
    const wrapped = Object.assign(
      new Error("private provider", { cause: failure }),
      {
        code: "STORAGE_FAILED",
      },
    );
    const message = runSaveMessage(new TerminalPersistenceError(wrapped));
    expect(message).toBe(RUN_SAVE_MESSAGES[reason]);
    expect(runSaveIssue(message)).toBe(reason);
    expect(new RunStepPersistenceError(wrapped).message).toBe(message);
    expect(message).not.toContain("private");
  });

  it("recognizes legacy saves without guessing from arbitrary error text", () => {
    expect(
      runSaveIssue(
        "任务状态保存失败；已停止执行。请检查存储，重新打开对话后确认恢复状态。",
      ),
    ).toBe("failed");
    expect(runSaveIssue("file name with EBUSY")).toBeUndefined();
    expect(runSaveMessage(new Error("ENOSPC"))).toBe(RUN_SAVE_MESSAGES.failed);
  });
});

describe("RunCheckpointService", () => {
  it.each(["ENOSPC", "CONFLICT", "EACCES", "CORRUPT"])(
    "retains the original terminal without automatically retrying %s",
    async (code) => {
      const record = vi.fn();
      const { service, conversations } = harness(record);
      const cause = Object.assign(new Error("secret path"), { code });
      conversations.finishRun.mockRejectedValueOnce(
        new Error("wrapper", { cause }),
      );
      await expect(
        service.persistTerminal(sessionId, { runId, status: "completed" }),
      ).rejects.toBeInstanceOf(TerminalPersistenceError);
      expect(record).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          operation: "run.save.terminal",
          level: "error",
          code,
          attempt: 1,
        }),
      );
      expect(JSON.stringify(record.mock.calls)).not.toContain("secret");
      expect(conversations.finishRun).toHaveBeenCalledOnce();
      expect(service.hasPending(sessionId)).toBe(true);
      await service.flush();
      expect(service.hasPending(sessionId)).toBe(false);
    },
  );

  it("bounds retries, then reconciles the same terminal even with unavailable diagnostics", async () => {
    const { service, conversations } = harness(() => {
      throw new Error("diagnostics offline");
    });
    const busy = Object.assign(new Error("locked"), {
      code: "EPERM",
      syscall: "rename",
    });
    conversations.finishRun.mockRejectedValue(busy);
    const reports = vi.fn(async () => []);
    await expect(
      service.persistTerminal(sessionId, {
        runId,
        status: "cancelled",
        loadDelegationReports: reports,
      }),
    ).rejects.toMatchObject({ cause: busy });
    expect(reports).toHaveBeenCalledOnce();
    expect(conversations.finishRun).toHaveBeenCalledTimes(3);
    expect(service.hasPending(sessionId)).toBe(true);
    conversations.finishRun.mockResolvedValue(undefined);
    await service.reconcileTerminal(sessionId, undefined);
    expect(service.hasPending(sessionId)).toBe(false);
  });

  it("filters arbitrary codes, paths and messages from failure diagnostics", async () => {
    const record = vi.fn();
    const { service, conversations } = harness(record);
    conversations.finishRun.mockRejectedValueOnce({
      name: "private-name",
      code: "private-code",
      message: "private-message",
      stack: "Error: private-message\n    at run (private-path:15:42)",
    });
    await expect(
      service.persistTerminal(sessionId, { runId, status: "failed" }),
    ).rejects.toBeInstanceOf(TerminalPersistenceError);
    expect(record).toHaveBeenCalledExactlyOnceWith({
      operation: "run.save.terminal",
      level: "error",
      code: "Error",
      attempt: 1,
      frames: ["15:42"],
    });
  });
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
