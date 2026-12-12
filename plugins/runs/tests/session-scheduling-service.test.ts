import { describe, expect, it, vi } from "vitest";
import type {
  Conversation,
  RunId,
  SessionId,
  ToolContext,
} from "@yomni/contracts";
import { HostError } from "../src/host-error";
import { SessionSchedulingService } from "../src/session-scheduling-service";
import { RunRegistry } from "../src/run-registry";
import { RunLiveState } from "../src/run-live-state";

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
  it("returns the exact terminal model issue without exposing the raw failure", async () => {
    const { service, conversation } = harness();
    Object.assign(conversation.run, { status: "failed", error: "Provider failure: MODEL_CONNECTION_RETIRED" });
    expect(await service.inspect(target, runId)).toEqual({
      busy: false, outcome: "failed", runId, modelIssue: "MODEL_CONNECTION_RETIRED",
    });
    expect(await service.inspect(target, "old-run")).toEqual({ busy: false, outcome: "unknown" });
  });
  it("returns a task worktree only to its owning plugin and project", async () => {
    const conversation: Conversation = {
      id: sessionId,
      projectId: "project",
      title: "Task",
      createdAt: "now",
      updatedAt: "now",
      messages: [],
      scheduledSource: {
        owner: "owner",
        taskId: "task",
        workbenchId: "board",
        projectId: "project",
        workspace: { kind: "git-worktree", path: "D:/owned-task" },
      },
    };
    const service = new SessionSchedulingService(
      { get: async () => conversation },
      new RunRegistry(),
    );
    const workspace = await service.workspace(target, "owner");
    expect(workspace).toEqual({ kind: "git-worktree", path: "D:/owned-task" });
    expect(workspace).not.toBe(conversation.scheduledSource!.workspace);
    await expect(service.workspace(target, "other-plugin")).rejects.toThrow(
      "owned",
    );
    await expect(
      service.workspace({ ...target, projectId: "other-project" }, "owner"),
    ).rejects.toThrow("unavailable");
  });
  it("projects redacted live text and tool identities without arguments, with a resumable sequence", async () => {
    const conversation: Conversation = {
      id: sessionId,
      projectId: "project",
      title: "Task",
      createdAt: "now",
      updatedAt: "now",
      scheduledSource: {
        owner: "owner",
        taskId: "task",
        workbenchId: "workbench",
        projectId: "project",
      },
      messages: [],
      run: {
        version: 1,
        runId,
        status: "running",
        phase: "model",
        startedAt: "now",
        updatedAt: "now",
      },
    };
    const registry = new RunRegistry(),
      live = new RunLiveState();
    registry.activate(runId, {
      ...target,
      controller: new AbortController(),
      external: false,
      acceptingInput: true,
      profileId: "profile",
      model: "model",
    });
    live.begin({ ...conversation.run!, sessionId, projectId: "project" });
    live.apply({
      type: "model.text.delta",
      sessionId,
      runId,
      delta: "Draft sk-" + "x".repeat(24),
    });
    live.apply({
      type: "tool.started",
      sessionId,
      runId,
      name: "read",
      call: { id: "call", name: "read", input: "PRIVATE_ARGUMENT" },
    });
    const service = new SessionSchedulingService(
      { get: async () => conversation },
      registry,
      live,
    );
    const pending = vi.fn(async () => true);
    const withApproval = new SessionSchedulingService({ get: async () => conversation }, registry, live, pending);
    expect((await withApproval.snapshot(target, runId, "owner")).waitingForInput).toBe(true);
    await expect(withApproval.snapshot(target, runId, "unrelated")).rejects.toThrow();
    expect(pending).toHaveBeenCalledExactlyOnceWith(target, runId);
    expect(await service.snapshot(target, runId, "owner")).toEqual({
      outcome: "running",
      text: "Draft [REDACTED]",
      runId,
      eventSequence: 2,
      tools: [{ id: "call", name: "read", title: "read" }],
    });
    live.apply({
      type: "tool.started",
      sessionId,
      runId,
      name: "read",
      call: {
        id: "second",
        name: "read",
        title: "Hint sk-" + "x".repeat(24),
        input: "PRIVATE_ARGUMENT",
      },
    });
    expect(
      (await service.snapshot(target, runId, "owner")).tools[1]?.title,
    ).toBe("Hint [REDACTED]");
    expect(live.read(sessionId, "old")).toBeUndefined();
    await expect(service.snapshot(target, runId, "forged")).rejects.toThrow();
    expect(await service.snapshot(target, "old", "owner")).toEqual({
      outcome: "unknown",
      text: "",
      tools: [],
    });
  });
  it("returns only the exact terminal message, even during early completion notification", async () => {
    let conversation: Conversation = {
      id: sessionId,
      projectId: "project",
      title: "Task",
      createdAt: "now",
      updatedAt: "now",
      scheduledSource: {
        owner: "owner",
        taskId: "task",
        workbenchId: "board",
        projectId: "project",
      },
      run: {
        version: 1,
        runId,
        status: "completed",
        phase: "model",
        startedAt: "now",
        updatedAt: "now",
        endMessageId: "final",
      },
      messages: [
        {
          id: "older",
          role: "assistant",
          content: "private older history",
          createdAt: "now",
        },
        {
          id: "tool",
          role: "tool",
          content: "private tool output",
          createdAt: "now",
        },
        {
          id: "final",
          role: "assistant",
          content: "exact terminal text",
          createdAt: "now",
        },
        {
          id: "later",
          role: "assistant",
          content: "unrelated later message",
          createdAt: "now",
        },
      ],
    };
    const registry = new RunRegistry();
    const service = new SessionSchedulingService(
      { get: async () => conversation },
      registry,
    );
    registry.activate(runId, {
      ...target,
      controller: new AbortController(),
      external: false,
      acceptingInput: false,
      profileId: selection.profileId,
      model: selection.model,
    });
    expect(await service.result(target, runId, "owner")).toEqual({
      outcome: "completed",
      text: "exact terminal text",
    });
    conversation = {
      ...conversation,
      run: { ...conversation.run!, startMessageId: "new-user-input" },
      messages: conversation.messages.map((message, index) =>
        index
          ? message
          : {
              ...message,
              selectedContext: {
                version: 1,
                revision: "older-input",
                hash: "a".repeat(64),
                sources: [],
              },
            },
      ),
    };
    expect(
      (await service.snapshot(target, runId, "owner")).context,
    ).toBeUndefined();
    expect(await service.result(target, "old-run", "owner")).toEqual({
      outcome: "unknown",
      text: "",
    });
    await expect(service.result(target, runId, "forged-owner")).rejects.toThrow(
      "owned",
    );
    await expect(service.stop(target, "old-run", "owner")).rejects.toThrow(
      "scope mismatch",
    );
    await service.stop(target, runId, "owner");
    expect(registry.get(runId)?.controller.signal.aborted).toBe(true);
    registry.deactivate(runId);
    conversation = { ...conversation, messages: [] };
    expect(await service.result(target, runId, "owner")).toEqual({
      outcome: "completed",
      text: "",
    });
  });

  it("bounds terminal text and rejects a forged independent authorization scope", async () => {
    const conversation: Conversation = {
      id: sessionId,
      projectId: "independent",
      title: "Task",
      createdAt: "now",
      updatedAt: "now",
      scheduledSource: {
        owner: "owner",
        projectId: "project",
        taskId: "task",
        workbenchId: "board",
      },
      run: {
        version: 1,
        runId,
        status: "failed",
        endMessageId: "final",
        phase: "model",
        startedAt: "now",
        updatedAt: "now",
      },
      messages: [
        {
          id: "final",
          role: "assistant",
          content: "x".repeat(100001),
          createdAt: "now",
        },
      ],
    };
    const service = new SessionSchedulingService(
      { get: async () => conversation },
      new RunRegistry(),
    );
    const independent = {
      ...target,
      projectId: "independent",
      authorizationProjectId: "project",
    };
    const result = await service.result(independent, runId, "owner");
    expect(result).toEqual({
      outcome: "failed",
      text: "x".repeat(100001),
    });
    await expect(
      service.result(
        { ...independent, authorizationProjectId: "other" },
        runId,
        "owner",
      ),
    ).rejects.toThrow("owned");
    await expect(
      service.inspect(
        { ...independent, authorizationProjectId: "other" },
        runId,
        "owner",
      ),
    ).rejects.toThrow("owned");
  });

  it("separates active, terminal and unknown run outcomes from session busy state", async () => {
    const { service, registry, activate, conversation } = harness();
    expect(await service.inspect(target, runId)).toEqual({
      busy: false,
      outcome: "completed",
      runId,
    });
    expect(await service.inspect(target, "another")).toEqual({
      busy: false,
      outcome: "unknown",
    });
    const token = registry.reserve(sessionId, "test")!;
    expect(await service.inspect(target)).toEqual({
      busy: true,
      outcome: "completed",
      runId,
    });
    registry.release(sessionId, token);
    conversation.run.status = "running";
    activate();
    expect(await service.inspect(target, runId)).toEqual({
      busy: true,
      outcome: "running",
      runId,
    });
    registry.get(runId)!.waitingForInput = new Set(["question"]);
    expect(await service.inspect(target)).toEqual({
      busy: true,
      outcome: "running",
      runId,
      waitingForInput: true,
    });
    expect(await service.inspect(target, "stale")).toEqual({
      busy: true,
      outcome: "unknown",
    });
    registry.get(runId)!.waitingForInput!.clear();
    expect((await service.inspect(target)).waitingForInput).toBeUndefined();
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
