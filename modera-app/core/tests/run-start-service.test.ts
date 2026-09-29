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
      "prepare-input",
      "recover-tools",
      "mark-start",
      "begin-run",
      "clear-start",
      "live-begin",
      "confirm-session",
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
});
