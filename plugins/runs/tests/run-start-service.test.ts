import { describe, expect, it, vi } from "vitest";
import type {
  ChatMessage,
  RunId,
  SessionId,
  StartRunInput,
} from "@yomni/contracts";
import { RunStartService } from "../src/run-start-service";
import { RunRegistry } from "../src/run-registry";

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

function harness(
  workspacePath = () => "D:/workspace",
  canStartIndependent: (owner: string, projectId: string) => boolean = () =>
    false,
  executors?: ConstructorParameters<typeof RunStartService>[7],
) {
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
    workspacePath,
    canStartIndependent,
    executors,
  );
  return { service, conversations, inputs, checkpoints, live, registry, order };
}

describe("RunStartService", () => {
  it("correlates a live submission only after activation, keeping run and message IDs independent", async () => {
    const { service, conversations, live } = harness();
    const submissionId = "f9ea8499-7097-48b3-a589-bbc8a3ce52bb";
    const started = await service.prepare({ ...input, submissionId });
    const [, , original, preparing] = conversations.beginRun.mock.calls[0]!;
    expect(preparing).not.toHaveProperty("submissionId");
    expect(started.runId).not.toBe(submissionId);
    expect(original.id).not.toBe(submissionId);
    expect(live.begin).toHaveBeenCalledWith(expect.objectContaining({
      submissionId, sessionId, runId: started.runId, startMessageId: original.id,
    }));
  });

  const turnExecutor = { source: "example.roles", id: "reviewer" };
  const turnAgent = { name: "Reviewer", reference: turnExecutor };
  const turnBinding = {
    ...turnAgent,
    kind: "agent",
    execution: { selection: input.selection, limits: { maxDurationMs: 5000 } },
  } as never;
  it("attributes only the selected turn and forgets the role after the active run", async () => {
    const prepare = vi.fn(async () => turnBinding);
    const { service, conversations, registry } = harness(undefined, undefined, {
      prepare, available: () => true,
    });
    conversations.get.mockResolvedValue({ projectId: input.projectId, messages: [user] } as never);
    const first = await service.prepare({ ...input, turnExecutor });
    expect(first.messages.at(-1)?.turnAgent).toEqual(turnAgent);
    expect(first.delegateDurationMs).toBe(5000);
    expect(registry.get(first.runId)?.turnBinding).toBe(turnBinding);
    expect(conversations.beginRun.mock.calls[0]?.at(-1)).toBeUndefined();
    registry.deactivate(first.runId);
    const next = await service.prepare({ ...input, content: "@Reviewer is plain text" });
    expect(next.messages.at(-1)?.turnAgent).toBeUndefined();
    expect(registry.get(next.runId)?.turnBinding).toBeUndefined();
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("resolves the original assistant again when continuing an interrupted turn", async () => {
    const prepare = vi.fn(async () => turnBinding);
    const { service, conversations } = harness(undefined, undefined, {
      prepare, available: () => true,
    });
    const runId = "first" as RunId;
    conversations.get.mockResolvedValue({
      projectId: input.projectId,
      messages: [{ ...user, turnAgent }],
      run: { runId, startMessageId: user.id, status: "interrupted" },
    } as never);
    const resumed = await service.prepare({ ...input, content: "", resumeRunId: runId });
    expect(resumed.executionBinding).toBe(turnBinding);
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ turnExecutor }), undefined, expect.anything());
  });

  it.each(["executionBinding", "scheduledSource", "sideConversation", "delegateExecution"])(
    "does not allow a mention to override %s",
    async (field) => {
      const { service, conversations } = harness();
      conversations.get.mockResolvedValue({ projectId: input.projectId, [field]: {} } as never);
      await expect(service.prepare({ ...input, turnExecutor })).rejects.toThrow("ordinary project chat");
      expect(conversations.beginRun).not.toHaveBeenCalled();
    },
  );

  it.each([
    { adapterId: "codex", boundAdapter: "codex", boundProfile: undefined, allowed: true },
    { adapterId: "claude-code", boundAdapter: "codex", boundProfile: undefined, allowed: false },
    { adapterId: null, boundAdapter: "codex", boundProfile: undefined, allowed: false },
    { adapterId: "custom-acp", boundAdapter: "custom-acp", boundProfile: "profile", allowed: true },
    { adapterId: "custom-acp", boundAdapter: "custom-acp", boundProfile: "alternate-profile", allowed: false },
  ])(
    "binds the launch policy to the prepared model only for its matching native adapter (%s)",
    async ({ adapterId, boundAdapter, boundProfile, allowed }) => {
      const { service, conversations, inputs } = harness();
      conversations.get.mockResolvedValue({
        projectId: input.projectId,
        launchApproval: { adapterId: boundAdapter, profileId: boundProfile, mode: "full" },
      } as never);
      inputs.prepare.mockResolvedValue({
        profile: {
          id: input.selection.profileId,
          enabled: true,
          ...(adapterId ? { connection: { kind: "agent", adapterId } } : {}),
        },
        attachments: [],
      } as never);
      await service.prepare(input);
      const run = conversations.beginRun.mock.calls[0]?.[3];
      expect(run.launchApproval).toEqual(
        allowed ? { profileId: "profile", mode: "full" } : undefined,
      );
    },
  );

  it("rejects an unavailable workspace before persisting a run", async () => {
    const { service, conversations, checkpoints } = harness();
    service.setWorkspaceLease(async () => {
      throw new Error("Resource removal in progress");
    });
    await expect(service.prepare(input)).rejects.toThrow("removal in progress");
    expect(conversations.beginRun).not.toHaveBeenCalled();
    expect(checkpoints.markStart).not.toHaveBeenCalled();
  });

  it("releases the workspace when revocation races with the durable start", async () => {
    const { service, conversations, registry, live } = harness();
    const controller = new AbortController();
    const release = vi.fn();
    service.setWorkspaceLease(async () => ({
      resource: "resource",
      path: "D:/workspace",
      owner: "workflow",
      generation: Symbol(),
      signal: controller.signal,
      assertActive: () => controller.signal.throwIfAborted(),
      release,
    }));
    conversations.beginRun.mockImplementationOnce(
      async (_session, _project, message, run) => {
        controller.abort(new Error("Workspace provider stopped"));
        return { messages: [message], run };
      },
    );
    await expect(service.prepare(input)).rejects.toThrow("provider stopped");
    expect(release).toHaveBeenCalledOnce();
    expect(registry.hasActiveSession(sessionId)).toBe(false);
    expect(live.begin).not.toHaveBeenCalled();
  });

  it("keeps the lease through execution and detaches its revocation when released", async () => {
    const { service } = harness();
    const controller = new AbortController();
    const release = vi.fn();
    service.setWorkspaceLease(async () => ({
      resource: "resource",
      path: "D:/workspace",
      owner: "workflow",
      generation: Symbol(),
      signal: controller.signal,
      assertActive: () => controller.signal.throwIfAborted(),
      release,
    }));
    const prepared = await service.prepare(input);
    expect(release).not.toHaveBeenCalled();
    prepared.releaseWorkspace();
    expect(release).toHaveBeenCalledOnce();
    controller.abort(new Error("Later provider shutdown"));
    expect(prepared.controller.signal.aborted).toBe(false);
  });

  it("binds the selected executor after staging the first workspace setup message", async () => {
    const runId = "workspace-setup" as RunId;
    const message: ChatMessage = {
      ...user,
      setupActivity: {
        runId,
        owner: "worktrees",
        title: "Preparing",
        completedTitle: "Ready",
        status: "done",
        steps: [],
      },
    };
    const binding = {
      execution: { selection: input.selection, limits: {} },
    } as never;
    const executors = {
      prepare: vi.fn(async () => binding),
      available: vi.fn(() => true),
    };
    const { service, conversations } = harness(undefined, undefined, executors);
    conversations.get.mockResolvedValue({
      projectId: input.projectId,
      messages: [message],
    } as never);
    const prepared = await service.prepare(
      { ...input, executor: { source: "roles", id: "engineer" } },
      message,
      false,
      undefined,
      undefined,
      runId,
    );
    expect(prepared.executionBinding).toBe(binding);
    expect(prepared.runId).toBe(runId);
    expect(conversations.beginRun.mock.calls[0]?.[2].id).toBe(message.id);
    expect(executors.prepare).toHaveBeenCalledOnce();
  });

  it.each(["history", "queued", "different-run"])(
    "still rejects executor changes with %s messages",
    async (scenario) => {
      const runId = "workspace-setup" as RunId;
      const message: ChatMessage = {
        ...user,
        ...(scenario !== "queued"
          ? {
              setupActivity: {
                runId,
                owner: "worktrees",
                title: "Preparing",
                completedTitle: "Ready",
                status: "done" as const,
                steps: [],
              },
            }
          : {}),
      };
      const executors = { prepare: vi.fn(), available: vi.fn(() => true) };
      const { service, conversations } = harness(
        undefined,
        undefined,
        executors,
      );
      conversations.get.mockResolvedValue({
        projectId: input.projectId,
        messages: [
          ...(scenario === "history" ? [{ ...user, id: "older" }] : []),
          message,
        ],
      } as never);
      await expect(
        service.prepare(
          { ...input, executor: { source: "roles", id: "engineer" } },
          message,
          false,
          undefined,
          undefined,
          scenario === "different-run" ? ("other-run" as RunId) : runId,
        ),
      ).rejects.toThrow("请新建会话");
      expect(executors.prepare).not.toHaveBeenCalled();
    },
  );
  it("captures the workspace before the first asynchronous boundary or conversation read", async () => {
    let root = "D:/projects/one";
    const workspacePath = vi.fn(() => root);
    const { service, conversations } = harness(workspacePath);
    const preparing = service.prepare(input);
    expect(workspacePath).toHaveBeenCalledWith(
      input.projectId,
      input.sessionId,
      undefined,
    );
    expect(conversations.get).not.toHaveBeenCalled();
    root = "D:/projects/two";
    expect((await preparing).workspacePath).toBe("D:/projects/one");
  });

  it("uses a canvas-selected directory for this run", async () => {
    const workspacePath = vi.fn(() => "D:/project");
    const { service } = harness(workspacePath);
    const prepared = await service.prepare({
      ...input,
      workspacePath: "D:/canvas-folder",
    });
    expect(prepared.workspacePath).toBe("D:/canvas-folder");
    expect(workspacePath).not.toHaveBeenCalled();
  });

  it("uses the bound resource workspace even when a caller supplies another directory", async () => {
    const workspacePath = vi.fn(() => "D:/resources/ordinary");
    const executors = {
      prepare: vi.fn(
        async (_input: StartRunInput, _stored: unknown, _context: unknown) =>
          undefined,
      ),
      available: vi.fn(() => true),
    };
    const { service, conversations } = harness(
      workspacePath,
      undefined,
      executors,
    );
    conversations.get.mockResolvedValue({
      projectId: input.projectId,
      workspaceBinding: {
        resourceId: "unrelated.directory",
        path: "D:/resources/ordinary",
      },
      messages: [],
    } as never);
    const prepared = await service.prepare({
      ...input,
      executor: { source: "unrelated.provider.source", id: "role" },
      workspacePath: "D:/other-project",
    });
    expect(prepared.workspacePath).toBe("D:/resources/ordinary");
    expect(executors.prepare.mock.calls[0]?.[2]).toMatchObject({
      workspacePath: "D:/resources/ordinary",
    });
  });

  it("rejects direct execution for a non-Agent model", async () => {
    const { service } = harness();
    await expect(
      service.prepare({ ...input, workspaceGuard: "allow" }),
    ).rejects.toThrow("Agent model");
  });

  it.each(["model", "persistence", "confirmation"])(
    "rechecks the independent task owner's authorization after %s work",
    async (boundary) => {
      let enabled = true;
      const authorize = vi.fn(() => enabled);
      const { service, conversations, inputs, registry } = harness(
        undefined,
        authorize,
      );
      const current = {
        projectId: input.projectId,
        scheduledSource: {
          owner: "board",
          taskId: "task",
          workbenchId: "board.workbench",
          projectId: "authorization-project",
          conversationMode: "native",
        },
        delegateExecution: {
          prompt: "Role",
          toolIds: ["read"],
          selection: input.selection,
          limits: { maxSteps: 3, maxTokens: 1000, maxDurationMs: 30000 },
        },
      };
      conversations.get.mockResolvedValue(current as never);
      if (boundary === "model")
        inputs.prepare.mockImplementationOnce(async () => {
          enabled = false;
          return {
            profile: { enabled: true, connection: undefined },
            attachments: [],
          };
        });
      if (boundary === "persistence")
        conversations.beginRun.mockImplementationOnce(
          async (_session, _project, message, run) => {
            enabled = false;
            return { messages: [message], run };
          },
        );
      if (boundary === "confirmation")
        conversations.get
          .mockResolvedValueOnce(current as never)
          .mockImplementationOnce(async () => {
            enabled = false;
            return current;
          });
      await expect(service.prepare(input)).rejects.toThrow(
        "unavailable in this scope",
      );
      expect(authorize).toHaveBeenCalledWith("board", "authorization-project");
      expect(registry.hasActiveSession(sessionId)).toBe(false);
      if (boundary === "model")
        expect(conversations.beginRun).not.toHaveBeenCalled();
    },
  );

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
      expect.objectContaining({
        runId: result.runId,
        status: "starting",
        model: input.selection.model,
      }),
      undefined,
      null,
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
      null,
      undefined,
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
    conversations.get
      .mockResolvedValueOnce({ projectId: "project" })
      .mockResolvedValueOnce(null as never);
    await expect(service.prepare(input)).rejects.toThrow("对话已删除");
    expect(checkpoints.reconcileStart).toHaveBeenCalledTimes(2);
    expect(checkpoints.clearStart).not.toHaveBeenCalled();
    expect(registry.hasActiveSession(sessionId)).toBe(false);
    expect(live.begin).not.toHaveBeenCalled();
  });

  it("does not start a run cancelled during session confirmation", async () => {
    const { service, conversations, checkpoints, registry, live } = harness();
    conversations.get
      .mockResolvedValueOnce({ projectId: "project" })
      .mockImplementationOnce(async () => {
        registry.cancelSession(sessionId);
        return { projectId: "project" };
      });
    await expect(service.prepare(input)).rejects.toMatchObject({
      name: "AbortError",
    });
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
