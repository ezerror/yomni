import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, SessionId, StartRunInput } from "@modera/contracts";
import { RunStartService } from "../apps/desktop/src/main/services/run-start-service";
import { RunRegistry } from "../apps/desktop/src/main/services/run-registry";

const sessionId = "session" as SessionId;
const input: StartRunInput = {
  sessionId,
  projectId: "project",
  content: "question",
  selection: { profileId: "profile", model: "model", reasoningEffort: "none" },
};
const user = {
  id: "user-message",
  role: "user",
  content: "question",
  createdAt: new Date(0).toISOString(),
} satisfies ChatMessage;

function harness() {
  const order: string[] = [];
  const registry = new RunRegistry();
  const conversations = {
    recoverToolExecution: vi.fn(async () => {
      order.push("recover-tools");
    }),
    beginRun: vi.fn(async (_session, _project, message, run) => {
      order.push("begin-run");
      return { messages: [message], run };
    }),
    get: vi.fn(async () => {
      order.push("confirm-session");
      return { projectId: "project" };
    }),
  };
  const inputs = {
    prepare: vi.fn(async () => {
      order.push("prepare-input");
      return {
        profile: { enabled: true, connection: undefined },
        attachments: [],
      };
    }),
  };
  const checkpoints = {
    reconcileStart: vi.fn(async () => {
      order.push("reconcile-start");
    }),
    reconcileTerminal: vi.fn(async () => {
      order.push("reconcile-terminal");
    }),
    markStart: vi.fn(() => {
      order.push("mark-start");
    }),
    clearStart: vi.fn(() => {
      order.push("clear-start");
    }),
  };
  const live = {
    begin: vi.fn(() => {
      order.push("live-begin");
    }),
  };
  const service = new RunStartService(
    conversations as never,
    inputs as never,
    checkpoints as never,
    registry,
    live as never,
    () => "D:/workspace",
  );
  return { service, conversations, inputs, checkpoints, live, registry, order };
}

describe("RunStartService", () => {
  it("confirms persistence before making a run active", async () => {
    const { service, conversations, checkpoints, registry, order } = harness();
    const result = await service.prepare(input);
    expect(order).toEqual([
      "reconcile-start",
      "reconcile-terminal",
      "confirm-session",
      "prepare-input",
      "recover-tools",
      "mark-start",
      "begin-run",
      "confirm-session",
      "live-begin",
      "clear-start",
    ]);
    expect(registry.get(result.runId)).toBeDefined();
    expect(result.messages).toHaveLength(1);
    expect(result.workspacePath).toBe("D:/workspace");
    expect(checkpoints.clearStart).toHaveBeenCalledWith(
      sessionId,
      result.runId,
    );
    expect(conversations.beginRun).toHaveBeenCalledWith(
      sessionId,
      "project",
      expect.objectContaining({ role: "user", content: "question" }),
      expect.objectContaining({ runId: result.runId, status: "starting" }),
      undefined,
    );
  });

  it("keeps the queued message identity when starting a queued turn", async () => {
    const { service, conversations } = harness();
    await service.prepare(input, user);
    expect(conversations.beginRun).toHaveBeenCalledWith(
      sessionId,
      "project",
      user,
      expect.anything(),
      user.id,
    );
  });

  it("does not activate a run when beginRun fails before confirmation", async () => {
    const { service, conversations, checkpoints, registry } = harness();
    conversations.beginRun.mockRejectedValueOnce(new Error("write uncertain"));
    await expect(service.prepare(input)).rejects.toThrow("write uncertain");
    expect(checkpoints.reconcileStart).toHaveBeenCalledTimes(2);
    expect(checkpoints.clearStart).not.toHaveBeenCalled();
    expect(registry.hasActiveSession(sessionId)).toBe(false);
  });

  it("reconciles a saved start when the session disappears before execution", async () => {
    const { service, conversations, checkpoints, registry, live } = harness();
    conversations.get.mockResolvedValueOnce({ projectId: "project" }).mockResolvedValueOnce(null as never);
    await expect(service.prepare(input)).rejects.toThrow("对话已删除");
    expect(checkpoints.reconcileStart).toHaveBeenCalledTimes(2);
    expect(checkpoints.clearStart).not.toHaveBeenCalled();
    expect(registry.hasActiveSession(sessionId)).toBe(false);
    expect(live.begin).not.toHaveBeenCalled();
  });

  it("does not start a run cancelled during session confirmation", async () => {
    const { service, conversations, checkpoints, registry, live } = harness();
    conversations.get.mockResolvedValueOnce({ projectId: "project" }).mockImplementationOnce(async () => {
      registry.cancelSession(sessionId);
      return { projectId: "project" };
    });
    await expect(service.prepare(input)).rejects.toMatchObject({ name: "AbortError" });
    expect(checkpoints.reconcileStart).toHaveBeenCalledTimes(2);
    expect(checkpoints.clearStart).not.toHaveBeenCalled();
    expect(registry.hasActiveSession(sessionId)).toBe(false);
    expect(live.begin).not.toHaveBeenCalled();
  });

  it("reconciles a saved start when activation loses a race", async () => {
    const { service, checkpoints, registry, live } = harness();
    vi.spyOn(registry, "activate").mockImplementationOnce(() => {
      throw new Error("session became busy");
    });
    await expect(service.prepare(input)).rejects.toThrow("session became busy");
    expect(checkpoints.reconcileStart).toHaveBeenCalledTimes(2);
    expect(checkpoints.clearStart).not.toHaveBeenCalled();
    expect(registry.hasActiveSession(sessionId)).toBe(false);
    expect(live.begin).not.toHaveBeenCalled();
  });
});
