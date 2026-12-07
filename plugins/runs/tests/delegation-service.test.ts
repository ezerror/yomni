import { describe, expect, it, vi } from "vitest";
import type {
  Conversation,
  ConversationExecutionBinding,
  RunId,
  SessionId,
  ToolContext,
  ModelProfile,
  DelegationBackgroundTask,
} from "@yomni/contracts";
import { REASONING_EFFORTS } from "@yomni/model-catalog";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";
import { randomUUID } from "node:crypto";
import { RunRegistry } from "../src/run-registry";
import { DelegationService } from "../src/delegation-service";
import { reasoningOptionProfile } from "../../../tools/test-fixtures/reasoning-option-profile";

const selection = {
  profileId: "profile",
  model: "test",
  reasoningEffort: "medium" as const,
};
async function harness(profileOptions?: readonly ModelProfile[]) {
  const owner = await conversationOwner();
  const conversations = owner.conversations;
  const parent = await conversations.create("project");
  await conversations.appendMessage(
    parent.id,
    {
      id: "u",
      role: "user",
      content: "parent secret",
      createdAt: "2026-11-01T00:00:00.000Z",
    },
    "project",
  );
  const runs = new RunRegistry();
  const controller = new AbortController();
  const runId = randomUUID() as RunId;
  runs.activate(runId, {
    sessionId: parent.id,
    projectId: "project",
    controller,
    acceptingInput: true,
    external: false,
    profileId: "profile",
    model: "test",
    selection,
  });
  let enabled = true;
  let ownsCall = true;
  const catalog = [
    { id: "read", requiredPermissions: ["yomni.fs.read"] },
    { id: "write", requiredPermissions: ["yomni.fs.write"] },
    { id: "spawn", requiredPermissions: ["yomni.runs.delegate"] },
    { id: "ask", requiredPermissions: [], executionKind: "interaction" },
  ];
  const execute = vi.fn(async () => "ok");
  const executor = {
    availableDefinitions: vi.fn(async () => catalog),
    open: vi.fn(async () => {}),
    closeRun: vi.fn(async () => {}),
    ownsActiveCall: () => ownsCall,
    ownsTool: (owner: string, id: string) =>
      owner === "plugin" && id === "spawn",
    definitions: () => catalog,
    execute,
    title: (name: string) => name,
    completedCall: () => undefined,
  };
  const start = vi.fn(async (input) => {
    const runId = randomUUID() as RunId;
    await conversations.beginRun(
      input.sessionId,
      input.projectId,
      {
        id: "task",
        role: "user",
        content: input.content,
        createdAt: "2026-11-01T00:00:00.000Z",
      },
      {
        version: 1,
        runId,
        status: "running",
        phase: "model",
        startedAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
      },
    );
    runs.activate(runId, {
      sessionId: input.sessionId,
      projectId: input.projectId,
      controller: new AbortController(),
      selection,
      acceptingInput: true,
      external: false,
      profileId: "profile",
      model: "test",
    });
    return { runId };
  });
  const models = {
    resolve: vi.fn(async () => ({ connection: undefined })),
    list: vi.fn(
      async () =>
        profileOptions ?? [
          {
            id: "api",
            name: "API",
            enabled: true,
            defaultModel: "test",
            models: ["test", "other"],
            baseUrl: "secret-endpoint",
            headers: { Authorization: "secret" },
          },
          { id: "disabled", enabled: false, models: [] },
          {
            id: "external",
            enabled: true,
            connection: { kind: "agent" },
            models: [],
          },
        ],
    ),
  };
  const service = new DelegationService(
    conversations,
    runs,
    executor as never,
    models as never,
    start,
    () => enabled,
  );
  const lifetime = new AbortController();
  const context: ToolContext = {
    sessionId: parent.id,
    projectId: "project",
    runId,
    toolCallId: "spawn-1",
    signal: controller.signal,
  };
  return {
    owner,
    conversations,
    parent,
    runs,
    controller,
    runId,
    executor,
    execute,
    start,
    service,
    context,
    lifetime,
    api: service.api("plugin", lifetime.signal),
    models,
    disable: () => {
      enabled = false;
      service.stopUnavailable();
    },
    disown: () => {
      ownsCall = false;
    },
  };
}
const definition = { id: "explorer", name: "Explorer", prompt: "Investigate" };

const engineering = {
  id: "engineering",
  name: "Engineering",
  prompt: "Coordinate delivery",
  tools: [],
};
const lead = {
  id: "lead",
  name: "Lead",
  prompt: "Coordinate implementation",
  tools: [],
};
const builder = {
  id: "builder",
  name: "Builder",
  prompt: "Edit the file",
  tools: ["write"],
};
const quality = {
  id: "quality",
  name: "Quality",
  prompt: "Coordinate verification",
  tools: [],
};
const checker = {
  id: "checker",
  name: "Checker",
  prompt: "Review the file",
  tools: ["read"],
};

async function reportingTeam(h: Awaited<ReturnType<typeof harness>>) {
  const binding: ConversationExecutionBinding = {
    reference: { source: "plugin.source", id: "team" },
    owner: "plugin",
    name: "Team",
    kind: "team",
    revision: "1",
    members: [engineering, lead, builder, quality, checker],
    reportsTo: [
      { memberId: lead.id, managerId: engineering.id },
      { memberId: builder.id, managerId: lead.id },
      { memberId: checker.id, managerId: quality.id },
    ],
    execution: {
      selection,
      prompt: "Coordinate delivery and verification",
      limits: {},
      toolIds: ["read"],
    },
  };
  const record = (await h.owner.records.get({ id: h.parent.id }))!;
  await h.owner.records.commit({
    id: record.id,
    expectedRevision: record.revision,
    patch: {
      preferences: {
        ...record.preferences,
        executorSelection: { binding: JSON.parse(JSON.stringify(binding)) },
      },
    },
  });
  return binding;
}

function taskContext(
  h: Awaited<ReturnType<typeof harness>>,
  task: { id: SessionId; runId?: RunId | undefined },
  toolCallId: string,
): ToolContext {
  return {
    ...h.context,
    sessionId: task.id,
    runId: task.runId!,
    toolCallId,
    signal: h.runs.get(task.runId!)!.controller.signal,
  };
}

describe("host delegation", () => {
  it("keeps primary and child budgets opt-in while enforcing explicit limits", async () => {
    const h = await harness();
    const resolve = (
      limits: typeof definition & { limits?: unknown },
      primary: boolean,
    ) =>
      h.service.resolveExecution(
        limits as never,
        selection,
        h.context,
        undefined,
        primary ? "primary" : undefined,
      );
    expect((await resolve(definition, true)).limits).toEqual({});
    expect((await resolve(definition, false)).limits).toEqual({});
    expect(
      (await resolve({ ...definition, limits: { maxSteps: 12 } }, true)).limits,
    ).toEqual({ maxSteps: 12 });
    expect(
      (await resolve({ ...definition, limits: { maxTokens: 700000 } }, false))
        .limits,
    ).toEqual({ maxTokens: 700000 });
    for (const limits of [
      { maxTokens: 0 },
      { maxTokens: null },
      { maxTokens: 2000001 },
    ])
      await expect(resolve({ ...definition, limits }, true)).rejects.toThrow(
        "Invalid subagent",
      );
  });

  it("freezes a member's tool policy and checks its model when delegated", async () => {
    const h = await harness();
    const unavailable = { ...selection, profileId: "removed" };
    const member = {
      ...definition,
      selection: unavailable,
      tools: "inherit" as const,
      limits: { maxSteps: 12 },
    };
    const binding = await h.service.resolveExecution(
      member,
      selection,
      h.context,
      undefined,
      "member",
    );
    expect(binding).toMatchObject({
      selection: unavailable,
      toolIds: ["read", "write"],
      limits: member.limits,
    });
    await expect(
      h.service.resolveExecution(
        { ...member, selection: { ...unavailable, profileId: "" } },
        selection,
        h.context,
        undefined,
        "member",
      ),
    ).rejects.toThrow("Invalid subagent model selection");
    expect(h.models.resolve).not.toHaveBeenCalled();

    h.models.resolve.mockRejectedValueOnce(new Error("Unavailable model"));
    await expect(h.api.spawn(h.context, member, "task")).rejects.toThrow(
      "Unavailable model",
    );
    expect(h.models.resolve).toHaveBeenCalledWith(unavailable.profileId);
    expect(h.start).not.toHaveBeenCalled();

    const healthy = { ...selection, profileId: "healthy", model: "other" };
    const child = await h.api.spawn(
      { ...h.context, toolCallId: "healthy-spawn" },
      { ...member, selection: healthy },
      "another task",
    );
    expect(h.models.resolve).toHaveBeenLastCalledWith(healthy.profileId);
    expect(h.start.mock.calls[0]?.[0]).toMatchObject({
      sessionId: child.id,
      selection: healthy,
    });
    expect(h.runs.get(h.runId)?.controller.signal.aborted).toBe(false);

    h.models.resolve.mockRejectedValueOnce(new Error("Unavailable model"));
    await expect(
      h.service.resolveExecution(
        member,
        selection,
        h.context,
        undefined,
        "primary",
      ),
    ).rejects.toThrow("Unavailable model");
  });

  it("enforces frozen team membership and keeps primary interactions separate from child authority", async () => {
    const h = await harness();
    const execution = await h.service.resolveExecution(
      { ...definition, tools: "inherit" },
      selection,
      h.context,
      undefined,
      "primary",
    );
    expect(execution.toolIds).toEqual(["read", "write", "spawn", "ask"]);
    const members = [
      { ...definition, prompt: "Saved instructions", tools: ["read"] },
    ];
    const record = (await h.owner.records.get({ id: h.parent.id }))!;
    await h.owner.records.commit({
      id: record.id,
      expectedRevision: record.revision,
      patch: {
        preferences: {
          ...record.preferences,
          executorSelection: {
            binding: JSON.parse(
              JSON.stringify({
                reference: { source: "any.source", id: "team" },
                owner: "plugin",
                name: "Team",
                kind: "team",
                revision: "1",
                execution,
                members,
              }),
            ),
          },
        },
      },
    });
    expect(await h.api.roles!(h.context)).toEqual(members);
    await expect(
      h.api.spawn(h.context, { ...definition, id: "unconfigured" }, "task"),
    ).rejects.toThrow("团队成员");
    const child = await h.api.spawn(
      h.context,
      { ...definition, prompt: "Override instructions", tools: "inherit" },
      "task",
    );
    expect(
      (await h.conversations.get(child.id))?.delegateExecution,
    ).toMatchObject({
      prompt: "Saved instructions",
      toolIds: ["read"],
    });
    expect(
      h.service
        .scopedExecutor(execution, h.context, false, true)
        .definitions()
        .map((tool) => tool.id),
    ).toContain("ask");
    expect(
      h.service
        .scopedExecutor(execution, h.context)
        .definitions()
        .map((tool) => tool.id),
    ).not.toContain("spawn");
  });

  it("lets read-only coordinators delegate through the frozen reporting chain with only their own controls", async () => {
    const h = await harness();
    const binding = await reportingTeam(h);
    const originalDefinitions = h.executor.definitions;
    h.executor.definitions = () => [
      ...originalDefinitions(),
      { id: "foreign-spawn", requiredPermissions: ["yomni.runs.delegate"] },
      {
        id: "mixed-spawn",
        requiredPermissions: ["yomni.runs.delegate", "yomni.fs.write"],
      },
    ];
    h.executor.ownsTool = (owner, id) =>
      owner === "plugin" && ["spawn", "mixed-spawn"].includes(id);
    const root = (await h.conversations.get(h.parent.id))!;
    const rootOwner = await h.service.organizationControlOwner(root);
    expect(rootOwner).toBe("plugin");
    const rootTools = h.service
      .scopedExecutor(binding.execution, h.context, false, true, rootOwner)
      .definitions();
    expect(rootTools.map(({ id }) => id)).toEqual(["read", "spawn"]);
    expect(rootTools[1]?.loadingMode).toBe("resident");
    expect(await h.api.roles!(h.context)).toEqual([engineering, quality]);
    await expect(
      h.api.spawn(h.context, builder, "skip the managers"),
    ).rejects.toThrow("团队成员");
    const eng = await h.api.spawn(
      h.context,
      engineering,
      "Coordinate the file write",
    );
    const qa = await h.api.spawn(
      { ...h.context, toolCallId: "spawn-quality" },
      quality,
      "Coordinate review",
    );
    const engContext = taskContext(h, eng, "spawn-lead");
    const qaContext = taskContext(h, qa, "spawn-checker");
    const engConversation = (await h.conversations.get(eng.id))!;
    expect(await h.service.organizationControlOwner(engConversation)).toBe(
      "plugin",
    );
    expect(
      h.service
        .scopedExecutor(
          engConversation.delegateExecution!,
          engContext,
          false,
          false,
          "plugin",
        )
        .definitions()
        .map(({ id }) => id),
    ).toEqual(["spawn"]);
    expect(await h.api.roles!(engContext)).toEqual([lead]);
    await expect(
      h.api.spawn(engContext, checker, "cross branches"),
    ).rejects.toThrow("团队成员");
    await expect(
      h.service.api("foreign", h.lifetime.signal).roles!(engContext),
    ).rejects.toThrow("Nested");
    const impl = await h.api.spawn(engContext, lead, "Assign the file write");
    const implContext = taskContext(h, impl, "spawn-builder");
    expect(await h.api.roles!(implContext)).toEqual([builder]);
    const fileTask = await h.api.spawn(
      implContext,
      { ...builder, tools: ["read"] },
      "Create result.txt",
    );
    expect(
      (await h.api.spawn(implContext, builder, "repeat the current tool call"))
        .id,
    ).toBe(fileTask.id);
    const fileConversation = (await h.conversations.get(fileTask.id))!;
    expect(fileConversation.delegationSource).toMatchObject({
      parentSessionId: impl.id,
      parentRunId: impl.runId,
    });
    expect(fileConversation.delegateExecution?.toolIds).toEqual(["write"]);
    expect(
      await h.service.organizationControlOwner(fileConversation),
    ).toBeUndefined();
    const fileContext = taskContext(h, fileTask, "write-file");
    await expect(h.api.roles!(fileContext)).rejects.toThrow("Nested");
    const workerTools = h.service.scopedExecutor(
      fileConversation.delegateExecution!,
      fileContext,
    );
    await expect(
      workerTools.execute(
        { id: "blocked", name: "spawn", input: {} },
        fileContext,
      ),
    ).rejects.toThrow("not allowed");
    await expect(
      workerTools.execute(
        { id: "real", name: "write", input: {} },
        fileContext,
      ),
    ).resolves.toBe("ok");
    const verifyTask = await h.api.spawn(
      qaContext,
      checker,
      "Verify result.txt",
    );
    await expect(h.api.stop(implContext, verifyTask.id)).rejects.toThrow(
      "outside this conversation",
    );
    expect((await h.api.list(implContext)).map(({ id }) => id)).toEqual([
      fileTask.id,
    ]);
    expect((await h.api.list(qaContext)).map(({ id }) => id)).toEqual([
      verifyTask.id,
    ]);

    await h.api.stop(h.context, eng.id);
    expect(h.runs.get(impl.runId!)?.controller.signal.aborted).toBe(true);
    expect(h.runs.get(fileTask.runId!)?.controller.signal.aborted).toBe(true);
    expect(h.runs.get(verifyTask.runId!)?.controller.signal.aborted).toBe(
      false,
    );
    const retry = await h.api.spawn(
      { ...h.context, toolCallId: "retry-engineering" },
      engineering,
      "Retry only engineering",
    );
    expect(retry.id).not.toBe(eng.id);
    expect(await h.api.roles!(taskContext(h, retry, "retry-lead"))).toEqual([
      lead,
    ]);
  });

  it("rechecks host tool availability before a manager can start a worker", async () => {
    const h = await harness();
    await reportingTeam(h);
    const forged = await h.conversations.createDelegate(
      "project",
      {
        mode: "foreground",
        owner: "plugin",
        parentSessionId: h.parent.id,
        parentRunId: h.runId,
        parentToolCallId: "forged",
        agentId: lead.id,
        agentName: lead.name,
      },
      { selection, prompt: lead.prompt, limits: {}, toolIds: [] },
    );
    const forgedRun = await h.start({
      sessionId: forged.id,
      projectId: "project",
      content: "Pretend the root directly assigned the implementation lead",
    });
    expect(await h.service.organizationControlOwner(forged)).toBeUndefined();
    await expect(
      h.api.roles!(
        taskContext(h, { id: forged.id, ...forgedRun }, "forged-roles"),
      ),
    ).rejects.toThrow("Nested");
    const eng = await h.api.spawn(h.context, engineering, "Coordinate");
    const impl = await h.api.spawn(
      taskContext(h, eng, "launch-lead"),
      lead,
      "Coordinate implementation",
    );
    const context = taskContext(h, impl, "launch-builder");
    const originalDefinitions = h.executor.definitions;
    h.executor.definitions = () =>
      originalDefinitions().filter(({ id }) => id !== "write");
    await expect(
      h.api.spawn(context, builder, "Create result.txt"),
    ).rejects.toThrow("not available to the parent or task scope");
    expect(await h.api.list(context)).toEqual([]);
    h.runs.deactivate(h.runId);
    await expect(h.api.roles!(context)).rejects.toThrow("Nested");
  });

  it("delivers finished worker reports only to their direct managers before the root gets a manager report", async () => {
    const h = await harness();
    await reportingTeam(h);
    const manager = await h.api.spawn(
      h.context,
      quality,
      "Coordinate verification",
    );
    const managerContext = taskContext(h, manager, "start-checker");
    const worker = await h.api.spawn(
      managerContext,
      checker,
      "Verify result.txt",
    );
    const finish = async (task: typeof worker, content: string) => {
      await h.conversations.finishRun(
        task.id,
        "project",
        task.runId!,
        "completed",
        {
          id: `final-${task.id}`,
          role: "assistant",
          content,
          createdAt: "2026-11-01T00:00:00.000Z",
        },
      );
      h.runs.deactivate(task.runId!);
      h.service.settled(task.id);
    };
    await finish(worker, "independent checker output");
    const rootReports = () =>
      h.service.takeReports(h.parent.id, h.runId, false, h.controller.signal);
    expect(await rootReports()).toEqual([]);
    const managerReports = await h.service.takeReports(
      manager.id,
      manager.runId!,
      false,
      managerContext.signal,
    );
    expect(managerReports).toHaveLength(1);
    expect(managerReports[0]?.content).toContain("independent checker output");
    await finish(manager, "verification accepted based on the worker report");
    const reports = await rootReports();
    expect(reports).toHaveLength(1);
    expect(reports[0]?.content).toContain(
      "verification accepted based on the worker report",
    );
    expect(reports[0]?.content).not.toContain("independent checker output");
  });

  it("cancels a bound primary when its public source disappears", async () => {
    const h = await harness();
    let sourceAvailable = true;
    h.service.trackExecutor(
      "provider",
      "project",
      h.parent.id,
      () => sourceAvailable,
    );
    h.service.stopUnavailable();
    expect(h.controller.signal.aborted).toBe(false);
    sourceAvailable = false;
    h.service.stopUnavailable();
    expect(h.controller.signal.aborted).toBe(true);
  });

  it("recovers interrupted child runs while retaining their identity and execution snapshot", async () => {
    const h = await harness();
    const child = await h.api.spawn(
      h.context,
      definition,
      "task before shutdown",
    );
    h.runs.deactivate(child.runId!);
    await h.conversations.interruptActiveRuns();
    const recovered = await h.conversations.get(child.id);
    expect(recovered?.run?.status).toBe("interrupted");
    expect(recovered?.delegationSource?.parentSessionId).toBe(h.parent.id);
    expect(recovered?.delegateExecution?.toolIds).toEqual(["read"]);
    expect((await h.api.list(h.context))[0]?.status).toBe("interrupted");
  });
  it("exposes bounded settings choices without model secrets or privileged delegation tools", async () => {
    const h = await harness();
    const options = await h.api.options!("project");
    const efforts = REASONING_EFFORTS.filter((effort) => effort !== "ultra");
    expect(options).toEqual({
      tools: [
        { id: "read", title: undefined },
        { id: "write", title: undefined },
      ],
      models: [
        {
          profileId: "api",
          name: "API",
          models: ["test", "other"],
          efforts: { test: efforts, other: efforts },
          defaultEfforts: { test: "none", other: "none" },
        },
      ],
    });
    expect(JSON.stringify(options)).not.toContain("secret");
    h.lifetime.abort();
    await expect(h.api.options!("project")).rejects.toBeDefined();
  });
  it("publishes real model reasoning metadata through delegation options", async () => {
    const h = await harness([reasoningOptionProfile]);
    const options = await h.api.options!("project");
    expect(options.models).toEqual([
      {
        profileId: "api",
        name: "API model options",
        models: ["plain", "automatic", "power", "custom"],
        efforts: {
          plain: ["none"],
          automatic: ["default"],
          power: ["low", "high", "max"],
          custom: ["none", "minimal", "xhigh"],
        },
        defaultEfforts: {
          plain: "none",
          automatic: "default",
          power: "high",
          custom: "xhigh",
        },
      },
    ]);
    expect(JSON.stringify(options)).not.toContain("secret");
    expect(h.executor.availableDefinitions).toHaveBeenCalledWith(
      "project",
      h.lifetime.signal,
    );
    expect(h.executor.open).not.toHaveBeenCalled();
    expect(h.executor.closeRun).not.toHaveBeenCalled();
  });
  it("persists launch failure and delivers the actual reason to the parent", async () => {
    const h = await harness();
    h.start.mockRejectedValueOnce(new Error("Model connection unavailable"));
    await expect(
      h.api.spawn(h.context, definition, "investigate"),
    ).rejects.toThrow("Model connection unavailable");
    expect((await h.api.list(h.context))[0]).toMatchObject({
      status: "failed",
      error: "Model connection unavailable",
    });
    const reports = await h.service.takeReports(
      h.parent.id,
      h.runId,
      false,
      h.controller.signal,
    );
    expect(reports[0]?.delegationReport).toMatchObject({ status: "failed" });
    expect(reports[0]?.content).toContain("Model connection unavailable");
  });
  it("starts independent foreground children together and joins all before the next model request", async () => {
    const h = await harness();
    const children = await Promise.all(
      [1, 2].map((index) =>
        h.api.spawn(
          { ...h.context, toolCallId: `parallel-${index}` },
          definition,
          `task-${index}`,
        ),
      ),
    );
    expect(children.every((child) => h.runs.hasActiveSession(child.id))).toBe(
      true,
    );
    let continued = false;
    const waiting = vi.fn(async (_waiting: boolean) => {});
    const reports = h.service
      .takeReports(h.parent.id, h.runId, false, h.controller.signal, waiting)
      .then((value) => {
        continued = true;
        return value;
      });
    const finish = async (index: number) => {
      const child = children[index]!;
      await h.conversations.finishRun(
        child.id,
        "project",
        child.runId!,
        "completed",
        {
          id: `final-${index}`,
          role: "assistant",
          content: `evidence-${index}`,
          createdAt: "2026-11-01T00:00:00.000Z",
        },
      );
      h.runs.deactivate(child.runId!);
      h.service.settled(child.id);
    };
    await finish(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(continued).toBe(false);
    expect(waiting).toHaveBeenCalledWith(true);
    await finish(1);
    expect(await reports).toHaveLength(2);
    expect(waiting.mock.calls.map(([value]) => value)).toEqual([true, false]);
  });
  it("lets background workers overlap parent work but joins at final completion", async () => {
    const h = await harness();
    await h.api.spawn(h.context, { ...definition, mode: "background" }, "work");
    expect(
      await h.service.takeReports(
        h.parent.id,
        h.runId,
        false,
        h.controller.signal,
      ),
    ).toEqual([]);
    const controller = new AbortController();
    const join = h.service.takeReports(
      h.parent.id,
      h.runId,
      true,
      controller.signal,
    );
    controller.abort();
    await expect(join).rejects.toBeDefined();
  });
  it("reports a detached task separately and publishes one update per settled task", async () => {
    const h = await harness();
    const child = await h.api.spawn(h.context, definition, "work with a detached task");
    let tasks: readonly DelegationBackgroundTask[] = [
      { id: "live", status: "running" },
      { id: "lost", status: "cancelling" },
      { id: "finished-before-report", status: "succeeded" },
    ];
    h.service.backgroundTasks = async (session) => {
      expect(session.id).toBe(child.id);
      expect(session.projectId).toBe("project");
      expect(session.run?.runId).toBe(child.runId);
      return tasks;
    };
    await h.conversations.finishRun(child.id, "project", child.runId!, "completed", {
      id: "child-answer",
      role: "assistant",
      content: "The child completed its own work.",
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    h.runs.deactivate(child.runId!);
    h.service.settled(child.id);
    const reports = () => h.service.takeReports(h.parent.id, h.runId, false, h.controller.signal);
    const [initial] = await reports();
    expect(initial?.delegationReport).toMatchObject({
      status: "completed",
      backgroundTasks: [
        { id: "live", status: "running" },
        { id: "lost", status: "cancelling" },
      ],
    });
    expect(initial?.content).toContain("live=running");
    await h.conversations.appendMessage(h.parent.id, initial!, "project");
    tasks = [{ id: "live", status: "failed" }];
    const settled = await reports();
    expect(settled.map((message) => message.delegationReport?.backgroundTasks?.[0]))
      .toEqual([{ id: "live", status: "failed" }, { id: "lost", status: "unknown" }]);
    expect(settled.every((message) => message.delegationReport?.taskUpdate))
      .toBe(true);
    for (const item of settled) await h.conversations.appendMessage(h.parent.id, item, "project");
    expect(await reports()).toEqual([]);
  });
  it("persists an isolated child and snapshots read-only tools; repeated calls are idempotent", async () => {
    const h = await harness();
    const first = await h.api.spawn(h.context, definition, "child task");
    const again = await h.api.spawn(h.context, definition, "retry");
    expect(first.id).toBe(again.id);
    expect(h.start).toHaveBeenCalledTimes(1);
    const child = (await h.conversations.get(first.id))!;
    expect(child.messages.map((message) => message.content)).toEqual([
      "child task",
    ]);
    expect(child.delegationSource).toMatchObject({
      owner: "plugin",
      parentSessionId: h.parent.id,
      parentRunId: h.runId,
      parentToolCallId: "spawn-1",
    });
    expect(child.delegateExecution?.toolIds).toEqual(["read"]);
    expect(await h.conversations.workspaceSession(child.id, "project")).toBe(
      h.parent.id,
    );
    await expect(
      h.conversations.workspaceSession(child.id, "other"),
    ).rejects.toThrow("another project");
    const executor = h.service.scopedExecutor(
      child.delegateExecution!,
      h.context,
    );
    await expect(
      executor.execute({ id: "x", name: "write", input: {} }, h.context),
    ).rejects.toThrow("not allowed");
    expect(h.execute).not.toHaveBeenCalled();
    await expect(
      executor.execute(
        { id: "x", name: "read", input: {} },
        { ...h.context, runId: "forged-run" },
      ),
    ).rejects.toThrow("scope mismatch");
    expect((await h.api.list(h.context)).map((item) => item.id)).toEqual([
      first.id,
    ]);
  });
  it("only inherits permitted operation tools and rechecks execution-time availability", async () => {
    const h = await harness();
    const child = await h.api.spawn(
      h.context,
      { ...definition, tools: "inherit" },
      "work",
    );
    const execution = (await h.conversations.get(child.id))!.delegateExecution!;
    expect(execution.toolIds).toEqual(["read", "write"]);
    const scoped = h.service.scopedExecutor(execution, h.context);
    await scoped.execute({ id: "x", name: "write", input: {} }, h.context);
    h.executor.definitions = () => [];
    await expect(
      scoped.execute({ id: "y", name: "write", input: {} }, h.context),
    ).rejects.toThrow("not allowed");
    expect(h.execute).toHaveBeenCalledTimes(1);
  });
  it("includes declared browser reads without granting arbitrary process tools", async () => {
    const h = await harness();
    h.executor.definitions = () =>
      [
        {
          id: "web_search",
          requiredPermissions: ["yomni.network.fetch", "yomni.process.spawn"],
          concurrency: "independent-read",
        },
        {
          id: "web_fetch",
          requiredPermissions: ["yomni.network.fetch", "yomni.process.spawn"],
          concurrency: "independent-read",
        },
        { id: "shell", requiredPermissions: ["yomni.process.spawn"] },
        {
          id: "spawn",
          requiredPermissions: ["yomni.runs.delegate"],
          concurrency: "independent-read",
        },
      ] as never;
    const child = await h.api.spawn(h.context, definition, "research news");
    const execution = (await h.conversations.get(child.id))!.delegateExecution!;
    expect(execution.toolIds).toEqual(["web_search", "web_fetch"]);
    const scoped = h.service.scopedExecutor(execution, h.context);
    await scoped.execute(
      { id: "search", name: "web_search", input: {} },
      h.context,
    );
    await expect(
      scoped.execute({ id: "shell", name: "shell", input: {} }, h.context),
    ).rejects.toThrow("not allowed");
  });
  it("rejects forged calls, project mismatch, forbidden tools, nested delegation and external runtimes", async () => {
    const h = await harness();
    await expect(
      h.api.spawn({ ...h.context, projectId: "other" }, definition, "task"),
    ).rejects.toThrow("live tool call");
    await expect(
      h.api.spawn(h.context, { ...definition, tools: ["spawn"] }, "task"),
    ).rejects.toThrow("not available");
    await expect(
      h.api.spawn(h.context, { ...definition, tools: ["ask"] }, "task"),
    ).rejects.toThrow("not available");
    await expect(
      h.api.spawn(
        h.context,
        { ...definition, limits: { maxDurationMs: -1 } },
        "task",
      ),
    ).rejects.toThrow("Invalid subagent");
    h.models.resolve.mockResolvedValueOnce({
      connection: { kind: "agent" },
    } as never);
    await expect(h.api.spawn(h.context, definition, "task")).rejects.toThrow(
      "External Agent",
    );
    const child = await h.api.spawn(h.context, definition, "task");
    await expect(
      h.api.list({ ...h.context, sessionId: child.id, runId: child.runId! }),
    ).rejects.toThrow("Nested");
    h.disown();
    await expect(h.api.list(h.context)).rejects.toThrow("live tool call");
  });
  it("starts all authorized concurrent requests without a fixed child quota", async () => {
    const h = await harness();
    const result = await Promise.allSettled(
      Array.from({ length: 5 }, (_, index) =>
        h.api.spawn(
          { ...h.context, toolCallId: `spawn-${index}` },
          definition,
          `task-${index}`,
        ),
      ),
    );
    expect(result.filter((item) => item.status === "fulfilled")).toHaveLength(
      5,
    );
    expect(result.filter((item) => item.status === "rejected")).toHaveLength(0);
    expect(h.start).toHaveBeenCalledTimes(5);
  });
  it("waits for selected children, bounds reports and does not redeliver a persisted report", async () => {
    const h = await harness();
    const child = await h.api.spawn(h.context, definition, "task");
    const waiting = h.api.wait(h.context, [child.id], 2000);
    const reports = h.service.takeReports(
      h.parent.id,
      h.runId,
      true,
      h.controller.signal,
    );
    await h.conversations.finishRun(
      child.id,
      "project",
      child.runId!,
      "completed",
      {
        id: "final",
        role: "assistant",
        content: "r".repeat(20000),
        createdAt: "2026-11-01T00:00:00.000Z",
      },
    );
    h.runs.deactivate(child.runId!);
    h.service.settled(child.id);
    expect((await waiting)[0]?.status).toBe("completed");
    const delivered = await reports;
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.content).toContain("r".repeat(20000));
    expect(delivered[0]?.content).not.toContain("Report truncated");
    await h.conversations.appendToolTurn(h.parent.id, delivered);
    expect(
      await h.service.takeReports(
        h.parent.id,
        h.runId,
        false,
        h.controller.signal,
      ),
    ).toEqual([]);
    expect((await h.conversations.get(child.id))?.run?.content).toHaveLength(
      20000,
    );
    await expect(h.api.wait(h.context, ["unrelated"], 0)).rejects.toThrow(
      "outside",
    );
    await expect(h.api.stop(h.context, "unrelated")).rejects.toThrow("outside");
  });
  it.each(["parent", "owner", "disable", "failure"])(
    "cancels children on %s lifetime end",
    async (reason) => {
      const h = await harness();
      const child = await h.api.spawn(h.context, definition, "task");
      const controller = h.runs.get(child.runId!)!.controller;
      if (reason === "parent") h.controller.abort();
      if (reason === "owner") h.lifetime.abort();
      if (reason === "disable") h.disable();
      if (reason === "failure") h.service.finishParent(h.runId);
      expect(controller.signal.aborted).toBe(true);
    },
  );
  it("revokes retained internal delegation handles after owner shutdown", async () => {
    const h = await harness();
    const api = h.service.api("plugin", h.lifetime.signal);
    await api.list(h.context);
    h.lifetime.abort();
    await expect(api.list(h.context)).rejects.toThrow();
    await expect(api.wait(h.context, ["child"], 0)).rejects.toThrow();
    await expect(api.stop(h.context, "child")).rejects.toThrow();
  });
});
