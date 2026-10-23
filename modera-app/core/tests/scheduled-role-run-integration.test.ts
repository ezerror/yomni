import { backendCommandClient } from "../apps/desktop/src/main/plugins/commands/backend-command-client";
import type { PluginUiRequest, ToolContext } from "@modera/contracts";
import { expect, test, vi } from "vitest";
import { mkdir, mkdtemp, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  DelegateDefinition,
  ModelAdapter,
  ModelRequest,
  RunEvent,
  SessionEvent,
  SessionId,
  StartRunInput,
} from "@modera/contracts";
import {
  AgentPluginRuntime,
  SessionEventJournal,
  ToolExecutor,
  ToolRegistry,
} from "@modera/agent-host";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { JsonConversationRepository } from "../apps/desktop/src/main/infrastructure/json-conversation-repository";
import { ScheduledWorkspaceService } from "../apps/desktop/src/main/services/scheduled-workspace-service";
import type { ScheduledRunHostApi } from "../apps/desktop/src/main/services/scheduled-run-host";
import { RunService } from "./fixtures/default-agent";
import { builtPlugin } from "./built-plugin";

const owner = "example.workflow";
const selection = {
  profileId: "profile",
  model: "test",
  reasoningEffort: "medium" as const,
};
const role: DelegateDefinition = {
  id: "worker",
  name: "Worker",
  prompt: "ROLE_POLICY_MARKER",
  tools: ["read_fixture"],
};

async function harness(
  mode:
    | "success"
    | "stall"
    | "denied"
    | "tokens"
    | "question"
    | "report"
    | "fail-once" = "success",
  isolated = false,
  nativeMode = true,
) {
  await builtPlugin("default-agent");
  const directory = await mkdtemp(join(tmpdir(), "modera-role-run-"));
  const repository = new JsonConversationRepository(directory);
  const conversations = new ConversationService(repository);
  const workspaces = new ScheduledWorkspaceService(conversations, () => ({
    available: () => true,
    allocate: async (request) => {
      const path = join(directory, `workspace-${request.taskId}`);
      await mkdir(path);
      return { kind: "git-worktree", path };
    },
  }));
  const events: RunEvent[] = [];
  const journal: SessionEvent[] = [];
  const requests: ModelRequest[] = [];
  const lifetime = new AbortController();
  const registry = new ToolRegistry();
  const native = await builtPlugin("interaction");
  const runtime = new AgentPluginRuntime(
    registry,
    () => true,
    async () => directory,
  );
  runtime.add({
    ...native.source,
    load: async () => {
      const module = await native.source.load();
      return {
        ...module,
        activate: (host) =>
          module.activate({
            ...host,
            command: backendCommandClient({
              owner: native.source.manifest.id,
              activation: host.signal,
              registry: runtime.commands,
              current: () => registry.currentContext(),
              scope: (project) =>
                runtime.scopeSignal(native.source.manifest.id, project),
              account: () => lifetime.signal,
              bindOperation() {},
            }),
          }),
      };
    },
  });
  await runtime.reconcile(new Set([native.source.manifest.id]));
  const read = vi.fn(async () => "exact tool evidence");
  const write = vi.fn(async () => "changed");
  const report = vi.fn(async (_input, context) => {
    const source = (await conversations.get(context.sessionId))!
      .scheduledSource!;
    const inspected = await service.inspectScheduledTarget(
      {
        projectId: context.projectId,
        sessionId: context.sessionId,
        selection,
        authorizationProjectId: source.projectId,
      },
      context.runId,
      owner,
    );
    if (
      !inspected.busy ||
      inspected.outcome !== "running" ||
      inspected.runId !== context.runId
    )
      throw new Error("Stale report run");
    return {
      reported: true,
      sessionId: context.sessionId,
      runId: context.runId,
    };
  });
  const unregisterReport = registry.register(owner, {
    definition: {
      id: "workflow_report",
      title: "Report",
      description: "Report",
      inputSchema: { type: "object" },
      requiredPermissions: ["pal.storage.write"],
    },
    execute: report,
  });
  for (const [id, permissions, execute] of [
    ["read_fixture", ["pal.fs.read"], read],
    ["write_fixture", ["pal.fs.write"], write],
    ["spawn_fixture", ["pal.runs.delegate"], write],
    ["schedule_fixture", ["pal.runs.schedule"], write],
  ] as const)
    registry.register("workspace", {
      definition: {
        id,
        title: id,
        description: id,
        inputSchema: { type: "object" },
        requiredPermissions: permissions,
      },
      isAvailable: (context) => !!context.workspacePath,
      execute,
    });
  registry.register("workspace", {
    definition: {
      id: "ask_fixture",
      title: "Ask",
      description: "Ask",
      inputSchema: { type: "object" },
      requiredPermissions: [],
      executionKind: "interaction",
    },
    execute: write,
  });
  const approvals = vi.fn(async () => true);
  const executor = new ToolExecutor(
    registry,
    approvals,
    new Set([
      "pal.fs.read",
      "pal.fs.write",
      "pal.storage.write",
      "pal.runs.delegate",
      "pal.runs.schedule",
    ]),
  );
  const adapter: ModelAdapter = {
    async *stream(request) {
      requests.push(request);
      if (mode === "fail-once" && requests.length === 1)
        throw new Error("Fixture transient model failure");
      if (mode === "stall") {
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          else
            request.signal.addEventListener("abort", () => resolve(), {
              once: true,
            });
        });
        request.signal.throwIfAborted();
      }
      const turnStart = request.messages.reduce(
        (last, message, index) => (message.role === "user" ? index : last),
        0,
      );
      const turn =
        mode === "report"
          ? request.messages.slice(turnStart)
          : request.messages;
      if (!turn.some((message) => message.role === "tool"))
        yield {
          type: "tool-call",
          id: mode === "report" ? `report-${request.runId}` : "fixture-call",
          name:
            mode === "question"
              ? "ask_user_question"
              : mode === "report"
                ? "workflow_report"
                : mode === "denied"
                  ? "write_fixture"
                  : "read_fixture",
          input:
            mode === "question"
              ? {
                  questions: [
                    {
                      id: "direction",
                      title: "Which direction?",
                      options: ["Continue", "Revise"],
                    },
                  ],
                }
              : {},
        };
      else yield { type: "text-delta", text: "Exact final role report." };
      yield {
        type: "completed",
        ...(mode === "tokens"
          ? { usage: { inputTokens: 100, outputTokens: 20 } }
          : {}),
      };
    },
  };
  let enabled = true;
  const available = (plugin: string, scope?: string) =>
    enabled && plugin === owner && scope === "project";
  const externalRuntime = vi.fn(
    (_profileId: string, _input: StartRunInput) => ({
      async *run() {
        yield { type: "text-delta", text: "External worktree completed." };
        yield { type: "completed" };
      },
    }),
  );
  const models = {
    connections: { runtime: externalRuntime },
    resolve: vi.fn(async (id: string) => ({
      id,
      enabled: true,
      name: "Fixture",
      protocol: "openai-chat",
      baseUrl: "https://example.invalid",
      defaultModel: "test",
      models: ["test", "role-model"],
      hasApiKey: true,
      updatedAt: "",
      ...(id === "external" ? { connection: { kind: "agent" } } : {}),
    })),
  };
  const createAdapter = vi.fn(
    (_profile: unknown, _input: StartRunInput) => adapter,
  );
  const attachment = {
    id: "12222222-2222-4222-8222-222222222222",
    name: "Evidence.txt",
    mimeType: "text/plain",
    size: 8,
  };
  const attachmentPort = {
    resolve: async (ids: readonly string[]) =>
      ids.map((id) => {
        if (id !== attachment.id) throw new Error("Attachment unavailable");
        return attachment;
      }),
    image: async () => {
      throw new Error("Fixture has no image");
    },
  };
  const service = new RunService(
    conversations,
    models as never,
    new SessionEventJournal({
      list: async (id) => journal.filter((event) => event.sessionId === id),
      append: async (event) => {
        journal.push(event);
      },
    }),
    (event) => {
      events.push(event);
    },
    createAdapter,
    executor,
    async (projectId, sessionId) =>
      (await conversations.scheduledWorkspace(sessionId, projectId))?.path ??
      join(
        directory,
        await conversations.workspaceSession(sessionId, projectId),
      ),
    attachmentPort,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    available,
    available,
  );
  const backend: ScheduledRunHostApi = {
    target: async (projectId, sessionId, chosen, authorizationProjectId) => ({
      projectId,
      sessionId,
      selection: chosen,
      ...(authorizationProjectId ? { authorizationProjectId } : {}),
    }),
    prepare: async (target, title, fresh, source) => {
      const previous =
        !fresh && target.sessionId
          ? await conversations.get(target.sessionId as SessionId)
          : undefined;
      const conversation =
        previous ?? (await conversations.create(target.projectId));
      if (!previous) await conversations.update(conversation.id, { title });
      const workspace = source?.workspace
        ? await workspaces.resolve(target.projectId, source)
        : previous?.scheduledSource?.workspace;
      if (source?.owner)
        await service.bindScheduledSource(conversation.id, {
          taskId: source.taskId,
          workbenchId: source.workbenchId,
          owner: source.owner,
          projectId: target.authorizationProjectId ?? target.projectId,
          ...(workspace ? { workspace } : {}),
          ...(source.conversationMode
            ? { conversationMode: source.conversationMode }
            : {}),
        });
      return { ...target, sessionId: conversation.id };
    },
    capture: async (context) => service.captureScheduledTarget(context),
    start: async (target) => {
      if (
        (await conversations.get(target.sessionId as SessionId))
          ?.delegateExecution
      )
        throw new Error("Use host conversation input");
      return service.start({
        ...target,
        sessionId: target.sessionId as SessionId,
        content: "ordinary",
      });
    },
    inspect: (target, runId, plugin) =>
      service.inspectScheduledTarget(target, runId, plugin),
    startRole: (...args) => service.startScheduledRole(...args),
    continueRole: (...args) => service.continueScheduledRole(...args),
    stop: (...args) => service.stopScheduledRun(...args),
    result: (...args) => service.scheduledRunResult(...args),
    snapshot: (...args) => service.scheduledRunSnapshot(...args),
  };
  // Exercise the internal RunService port directly; there is no plugin SDK injection.
  const api: import("@modera/contracts").PluginSchedulingApi = {
    ...backend,
    prepare: (target, title, fresh, source) =>
      backend.prepare!(
        target,
        title,
        fresh,
        source ? { ...source, owner } : undefined,
      ),
    workspace: (target) => backend.workspace!(owner, target),
    archiveWorkspace: (target) => backend.archiveWorkspace!(owner, target),
    workspaceStatus: (target) => backend.workspaceStatus!(owner, target),
    createWorkspaceBranch: (target, name) =>
      backend.createWorkspaceBranch!(owner, target, name),
    startRole: (target, role, prompt, signal, options) =>
      backend.startRole!(
        owner,
        target,
        role,
        prompt,
        AbortSignal.any([signal, lifetime.signal]),
        options,
      ),
    continueRole: (target, previous, prompt, signal) =>
      backend.continueRole!(
        owner,
        target,
        previous,
        prompt,
        AbortSignal.any([signal, lifetime.signal]),
      ),
    stop: (target, runId) => backend.stop!(owner, target, runId),
    result: (target, runId) => backend.result!(owner, target, runId),
    snapshot: (target, runId) => backend.snapshot!(owner, target, runId),
    inspect: (target, runId) => backend.inspect(target, runId, owner),
  };
  if (!api.startRole || !api.stop || !api.result)
    throw new Error("Role execution capability missing");
  const roleApi = {
    ...api,
    startRole: api.startRole,
    stop: api.stop,
    result: api.result,
  };
  const target = await api.prepare!(
    {
      projectId: isolated ? "project" : "independent",
      sessionId: "",
      selection,
      ...(!isolated ? { authorizationProjectId: "project" } : {}),
    },
    "Task title",
    true,
    {
      taskId: "task",
      workbenchId: "example.workflow.workbench",
      owner: "forged",
      ...(nativeMode ? { conversationMode: "native" as const } : {}),
      ...(isolated ? { workspace: "git-worktree" } : {}),
    },
  );
  return {
    externalRuntime,
    directory,
    repository,
    conversations,
    service,
    api: roleApi,
    target,
    requests,
    events,
    models,
    createAdapter,
    attachment,
    read,
    write,
    report,
    runtime,
    presentation: (
      name: "read" | "respond",
      input: unknown,
      context: ToolContext,
      request: PluginUiRequest,
    ) =>
      runtime.commands.executeBound(
        native.source.manifest.id,
        "pal.interaction.presentation." + name,
        input,
        context,
        request,
        [
          "pal.interaction.presentation.read",
          "pal.interaction.presentation.respond",
        ],
      ),
    executor,
    registry,
    unregisterReport,
    approvals,
    lifetime,
    available,
    disable: () => {
      enabled = false;
      service.delegation.stopUnavailable();
    },
    async settle(runId: string) {
      await vi.waitFor(async () =>
        expect(
          (await service.inspectScheduledTarget(target, runId, owner)).busy,
        ).toBe(false),
      );
      return api.result!(target, runId);
    },
    async dispose() {
      service.cancelAll();
      lifetime.abort();
      await vi.waitFor(async () =>
        expect(
          (await service.list()).every((run) =>
            ["completed", "cancelled", "failed", "interrupted"].includes(
              run.status,
            ),
          ),
        ).toBe(true),
      );
      await service.closeObservationReplay();
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("owner-bound role continuation keeps the failed conversation and rejects stale run identities", async () => {
  const h = await harness("fail-once");
  try {
    const first = await h.api.startRole(
      h.target,
      role,
      "Original task",
      h.lifetime.signal,
    );
    expect((await h.settle(first.runId)).outcome).toBe("failed");
    const before = (await h.conversations.get(
      h.target.sessionId as SessionId,
    ))!;
    await expect(
      h.service.continueScheduledRole(
        "other-plugin",
        h.target,
        first.runId,
        "Try again",
        h.lifetime.signal,
      ),
    ).rejects.toThrow();
    await expect(
      h.api.continueRole!(
        h.target,
        "wrong-run",
        "Try again",
        h.lifetime.signal,
      ),
    ).rejects.toThrow("current failed role run");
    const second = await h.api.continueRole!(
      h.target,
      first.runId,
      "Use the previous context and finish",
      h.lifetime.signal,
    );
    expect(second.runId).not.toBe(first.runId);
    expect((await h.settle(second.runId)).outcome).toBe("completed");
    const after = (await h.conversations.get(h.target.sessionId as SessionId))!;
    expect(after.id).toBe(before.id);
    expect(
      after.messages.some((message) => message.content === "Original task"),
    ).toBe(true);
    expect(
      after.messages.some(
        (message) => message.content === "Use the previous context and finish",
      ),
    ).toBe(true);
    expect(JSON.stringify(h.requests.at(-1)?.messages)).toContain(
      "ROLE_POLICY_MARKER",
    );
    await expect(
      h.api.continueRole!(
        h.target,
        first.runId,
        "Try again",
        h.lifetime.signal,
      ),
    ).rejects.toThrow("current failed role run");
  } finally {
    await h.dispose();
  }
});

test("compiled role followups exclude old history and checkpoints but retain native records and role policy", async () => {
  const h = await harness();
  try {
    const seed = await h.api.startRole(
      h.target,
      role,
      "UNSELECTED_HISTORY",
      h.lifetime.signal,
    );
    await h.settle(seed.runId);
    const previous = (await h.conversations.get(
      h.target.sessionId as SessionId,
    ))!;
    await h.conversations.saveContextCheckpoint(previous.id, {
      version: 1,
      throughMessageId: previous.messages.at(-1)!.id,
      summary: "UNSELECTED_CHECKPOINT",
      createdAt: new Date().toISOString(),
    });
    const before = h.requests.length;
    const content =
      "Graph question\n\n[Context: chosen parent]\nSELECTED_EVIDENCE";
    const followup = await h.service.start({
      projectId: h.target.projectId,
      sessionId: previous.id,
      selection,
      content,
      contextMode: "compiled",
      contextInput: "Graph question",
    });
    await h.settle(followup.runId);
    const requests = h.requests.slice(before);
    expect(requests.length).toBeGreaterThan(1);
    for (const request of requests) {
      const serialized = JSON.stringify(request.messages);
      expect(serialized).toContain("SELECTED_EVIDENCE");
      expect(serialized).toContain("ROLE_POLICY_MARKER");
      expect(serialized).not.toContain("UNSELECTED_HISTORY");
      expect(serialized).not.toContain("UNSELECTED_CHECKPOINT");
      expect(
        request.messages.filter((message) => message.role === "user"),
      ).toHaveLength(1);
    }
    const persisted = (await h.repository.get(previous.id))!;
    expect(
      persisted.messages.some(
        (message) => message.content === "UNSELECTED_HISTORY",
      ),
    ).toBe(true);
    expect(
      persisted.messages.find((message) => message.content === content),
    ).toMatchObject({
      contextMode: "compiled",
      contextInput: "Graph question",
    });
    expect(persisted.contextCheckpoint?.summary).toBe("UNSELECTED_CHECKPOINT");
  } finally {
    await h.dispose();
  }
});

test("fresh role startup retains compiled original question through the native input pipeline", async () => {
  const h = await harness();
  try {
    const content =
      "Graph question\n\n[Context: parents]\nSELECTED_PARENT_EVIDENCE";
    const started = await h.api.startRole(
      h.target,
      role,
      content,
      h.lifetime.signal,
      {
        workflowTools: ["ask_user_question"],
        contextMode: "compiled",
        contextInput: "Graph question",
      },
    );
    await h.settle(started.runId);
    const persisted = (await h.repository.get(
      h.target.sessionId as SessionId,
    ))!;
    expect(
      persisted.messages.find((message) => message.role === "user"),
    ).toMatchObject({
      content,
      contextMode: "compiled",
      contextInput: "Graph question",
    });
    expect(h.requests.length).toBeGreaterThan(0);
    for (const request of h.requests) {
      expect(JSON.stringify(request.messages)).toContain(
        "SELECTED_PARENT_EVIDENCE",
      );
      expect(JSON.stringify(request.messages)).toContain("ROLE_POLICY_MARKER");
      expect(
        request.messages.filter((message) => message.role === "user"),
      ).toHaveLength(1);
    }
  } finally {
    await h.dispose();
  }
});

test("fresh role startup rejects invalid compiled envelopes before persisting messages", async () => {
  const h = await harness();
  try {
    await expect(
      h.api.startRole(h.target, role, "Question", h.lifetime.signal, {
        workflowTools: [],
        contextInput: "Question",
      }),
    ).rejects.toThrow("compiled role context");
    await expect(
      h.api.startRole(h.target, role, "Question", h.lifetime.signal, {
        workflowTools: [],
        contextMode: "compiled",
      }),
    ).rejects.toThrow("compiled role context");
    await expect(
      h.api.startRole(h.target, role, "Question", h.lifetime.signal, {
        workflowTools: [],
        contextMode: "compiled",
        contextInput: "Different",
      }),
    ).rejects.toThrow("original input");
    expect(
      (await h.repository.get(h.target.sessionId as SessionId))!.messages,
    ).toHaveLength(0);
    expect(h.requests).toHaveLength(0);
  } finally {
    await h.dispose();
  }
});

test("external agents and mismatched original input cannot silently bypass compiled context", async () => {
  const h = await harness();
  try {
    const conversation = await h.conversations.create("project");
    const input = {
      projectId: "project",
      sessionId: conversation.id,
      selection,
      content: "Graph question",
      contextMode: "compiled" as const,
    };
    await expect(
      h.service.start({ ...input, contextInput: "Different question" }),
    ).rejects.toThrow("original input");
    await expect(
      h.service.start({
        ...input,
        selection: { ...selection, profileId: "external" },
      }),
    ).rejects.toThrow("compiled context boundaries");
    expect((await h.conversations.get(conversation.id))?.messages).toHaveLength(
      0,
    );
    expect(h.requests).toHaveLength(0);
  } finally {
    await h.dispose();
  }
});

test("parentless role launches enforce a persisted model/prompt/tools snapshot and retrieve only its terminal text after restart", async () => {
  const h = await harness();
  try {
    const chosen = {
      ...role,
      selection: { ...selection, model: "role-model" },
      limits: { maxSteps: 3, maxTokens: 10000, maxDurationMs: 30000 },
    };
    const starting = h.api.startRole(
      h.target,
      chosen,
      "Task input",
      h.lifetime.signal,
    );
    chosen.name = "Renamed after launch";
    chosen.prompt = "MUTATED_POLICY";
    chosen.selection.model = "test";
    chosen.tools = ["write_fixture"];
    chosen.limits.maxSteps = 1;
    const started = await starting;
    expect(await h.settle(started.runId)).toEqual({
      outcome: "completed",
      text: "Exact final role report.",
    });
    const conversation = (await h.conversations.get(
      h.target.sessionId as SessionId,
    ))!;
    expect(conversation.title).toBe("Task title");
    expect(conversation.delegationSource).toBeUndefined();
    expect(conversation.scheduledSource?.owner).toBe(owner);
    expect(conversation.scheduledSource?.conversationMode).toBe("native");
    expect(conversation.delegateExecution).toEqual({
      roleName: "Worker",
      prompt: "ROLE_POLICY_MARKER",
      selection: { ...selection, model: "role-model" },
      toolIds: ["read_fixture"],
      limits: { maxSteps: 3, maxTokens: 10000, maxDurationMs: 30000 },
    });
    expect(h.createAdapter.mock.calls[0]?.[1]?.selection.model).toBe(
      "role-model",
    );
    expect(h.requests[0]?.workspacePath).toBe(
      join(h.directory, h.target.sessionId),
    );
    expect(JSON.stringify(h.requests[0]?.messages)).toContain(
      "ROLE_POLICY_MARKER",
    );
    expect(JSON.stringify(h.requests)).not.toContain("MUTATED_POLICY");
    expect(h.requests[0]?.tools.map((tool) => tool.id)).toEqual([
      "read_fixture",
    ]);
    expect(h.read).toHaveBeenCalledOnce();
    expect(h.write).not.toHaveBeenCalled();
    expect(h.approvals).toHaveBeenCalled();
    await expect(
      h.api.startRole(h.target, role, "second attempt", h.lifetime.signal),
    ).rejects.toThrow("fresh");
    await expect(
      h.api.start(h.target, "ordinary bypass", h.lifetime.signal),
    ).rejects.toThrow();
    await expect(
      h.service.enqueue({
        ...h.target,
        runId: started.runId,
        sessionId: h.target.sessionId as SessionId,
        content: "stale queue",
      }),
    ).rejects.toThrow();
    const reopened = new ConversationService(
      new JsonConversationRepository(h.directory),
    );
    const { SessionSchedulingService } =
      await import("../apps/desktop/src/main/services/session-scheduling-service");
    const { RunRegistry } =
      await import("../apps/desktop/src/main/services/run-registry");
    const recovered = new SessionSchedulingService(reopened, new RunRegistry());
    expect(await recovered.result(h.target, started.runId, owner)).toEqual({
      outcome: "completed",
      text: "Exact final role report.",
    });
    expect(await recovered.result(h.target, "unrelated-run", owner)).toEqual({
      outcome: "unknown",
      text: "",
    });
  } finally {
    await h.dispose();
  }
});

test("malicious role calls cannot bypass the execution-time allowlist", async () => {
  const h = await harness("denied");
  try {
    const started = await h.api.startRole(
      h.target,
      role,
      "Task",
      h.lifetime.signal,
    );
    expect((await h.settle(started.runId)).outcome).toBe("failed");
    expect(h.write).not.toHaveBeenCalled();
    const conversation = await h.conversations.get(
      h.target.sessionId as SessionId,
    );
    expect(conversation?.run?.error).toBeTruthy();
  } finally {
    await h.dispose();
  }
});

test("selected context reaches the actual model request without changing role policy and persists its source audit", async () => {
  const h = await harness();
  try {
    const context = {
      version: 1 as const,
      revision: "graph-revision",
      sources: [
        {
          id: "evidence",
          title: "Paper",
          kind: "material" as const,
          text: "INCLUDED_EVIDENCE",
        },
      ],
    };
    const started = await h.api.startRole(
      h.target,
      role,
      "Summarize selected evidence",
      h.lifetime.signal,
      { workflowTools: [], context },
    );
    await h.settle(started.runId);
    const request = h.requests[0]!;
    expect(
      request.messages.find((message) => message.role === "user")?.content,
    ).toContain("> INCLUDED_EVIDENCE");
    expect(JSON.stringify(request.messages)).not.toContain("EXCLUDED_BRANCH");
    expect(
      request.messages
        .filter((message) => message.role === "system")
        .map((message) => message.content)
        .join("\n"),
    ).not.toContain("INCLUDED_EVIDENCE");
    expect(
      (await h.conversations.get(h.target.sessionId as SessionId))?.messages[0]
        ?.selectedContext,
    ).toMatchObject({
      revision: "graph-revision",
      sources: [{ id: "evidence" }],
    });
    expect(await h.api.snapshot!(h.target, started.runId)).toMatchObject({
      outcome: "completed",
      text: "Exact final role report.",
      context: { revision: "graph-revision" },
    });
    expect(await h.api.snapshot!(h.target, "replaced")).toEqual({
      outcome: "unknown",
      text: "",
      tools: [],
    });
    await expect(
      h.service.scheduledRunSnapshot(
        "different-plugin",
        h.target,
        started.runId,
      ),
    ).rejects.toThrow("owned");
  } finally {
    await h.dispose();
  }
});

test("role tasks preserve native attachments alongside selected context through the actual model request", async () => {
  const h = await harness();
  try {
    const context = {
      version: 1 as const,
      revision: "graph",
      sources: [
        {
          id: "source",
          title: "Source",
          kind: "material" as const,
          text: "EVIDENCE",
        },
      ],
    };
    const started = await h.api.startRole(
      h.target,
      role,
      "Read the attachment",
      h.lifetime.signal,
      { workflowTools: [], context, attachmentIds: [h.attachment.id] },
    );
    await h.settle(started.runId);
    expect(
      h.requests[0]?.messages.find((message) => message.role === "user")
        ?.attachments,
    ).toEqual([h.attachment]);
    expect(
      (await h.conversations.get(h.target.sessionId as SessionId))?.messages[0],
    ).toMatchObject({
      attachments: [h.attachment],
      selectedContext: { revision: "graph" },
    });
  } finally {
    await h.dispose();
  }
});

test("role startup rejects duplicate or unavailable attachments before binding execution", async () => {
  const h = await harness();
  try {
    await expect(
      h.api.startRole(h.target, role, "Task", h.lifetime.signal, {
        workflowTools: [],
        attachmentIds: [h.attachment.id, h.attachment.id],
      }),
    ).rejects.toThrow("attachment identities");
    await expect(
      h.api.startRole(h.target, role, "Task", h.lifetime.signal, {
        workflowTools: [],
        attachmentIds: ["33333333-3333-4333-8333-333333333333"],
      }),
    ).rejects.toThrow("unavailable");
    expect(
      (await h.conversations.get(h.target.sessionId as SessionId))
        ?.delegateExecution,
    ).toBeUndefined();
    expect(h.requests).toEqual([]);
  } finally {
    await h.dispose();
  }
});

test("workflow tools expose native questions and owner reporting without changing saved read-only roles", async () => {
  const h = await harness("question");
  try {
    const saved = structuredClone(role);
    const options = { workflowTools: ["ask_user_question", "workflow_report"] };
    const launch = h.api.startRole(
      h.target,
      saved,
      "Clarify task",
      h.lifetime.signal,
      options,
    );
    options.workflowTools.push("write_fixture");
    const started = await launch;
    const context = {
      projectId: h.target.projectId,
      sessionId: h.target.sessionId,
      runId: "user-interface",
      signal: h.lifetime.signal,
    };
    const request = {
      id: "pal.interaction.result",
      sessionId: h.target.sessionId,
      toolCallId: "fixture-call",
      locale: "en",
      tool: {
        name: "ask_user_question",
        input: {
          questions: [
            {
              id: "direction",
              title: "Which direction?",
              options: ["Continue", "Revise"],
            },
          ],
        },
      },
    };
    await vi.waitFor(async () =>
      expect(await h.presentation("read", {}, context, request)).toMatchObject({
        question: { questions: [{ id: "direction" }] },
      }),
    );
    expect(await h.api.inspect(h.target)).toEqual({
      busy: true,
      outcome: "running",
      runId: started.runId,
      waitingForInput: true,
    });
    expect(await h.api.snapshot!(h.target, started.runId)).toMatchObject({
      outcome: "running",
      waitingForInput: true,
      tools: [{ id: "fixture-call", name: "ask_user_question" }],
    });
    expect(
      JSON.stringify(await h.api.snapshot!(h.target, started.runId)),
    ).not.toContain("Which direction?");
    expect(await h.api.inspect(h.target, "stale")).toEqual({
      busy: true,
      outcome: "unknown",
    });
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]?.tools.map((tool) => tool.id).sort()).toEqual([
      "ask_user_question",
      "read_fixture",
      "workflow_report",
    ]);
    expect(JSON.stringify(h.requests[0]?.messages)).not.toContain(
      "cannot delegate further or ask the user questions",
    );
    expect(h.approvals).not.toHaveBeenCalled();
    await h.service.enqueue({
      ...h.target,
      sessionId: h.target.sessionId as SessionId,
      runId: started.runId,
      content: "Keep the output concise",
      timing: "steer",
    });
    expect(h.requests).toHaveLength(1);
    expect((await h.api.inspect(h.target)).waitingForInput).toBe(true);
    await expect(
      h.presentation(
        "respond",
        {
          action: "answer",
          value: JSON.stringify({
            answers: {
              direction: { questionId: "direction", selectedIds: ["o-0"] },
            },
          }),
        },
        { ...context, sessionId: "other-session" },
        request,
      ),
    ).rejects.toThrow();
    expect(h.requests).toHaveLength(1);
    await h.presentation(
      "respond",
      {
        action: "answer",
        value: JSON.stringify({
          answers: {
            direction: {
              questionId: "direction",
              selectedIds: ["o-1"],
              otherText: "Keep scope small",
            },
          },
        }),
      },
      context,
      request,
    );
    expect(await h.settle(started.runId)).toEqual({
      outcome: "completed",
      text: "Exact final role report.",
    });
    expect(h.requests).toHaveLength(2);
    expect(h.requests.every((request) => request.runId === started.runId)).toBe(
      true,
    );
    expect(JSON.stringify(h.requests[1]?.messages)).toContain(
      "Keep scope small",
    );
    expect(JSON.stringify(h.requests[1]?.messages)).toContain(
      "Keep the output concise",
    );
    expect(saved).toEqual(role);
    const conversation = (await h.conversations.get(
      h.target.sessionId as SessionId,
    ))!;
    expect(conversation.delegateExecution?.toolIds).toEqual([
      "read_fixture",
      "ask_user_question",
      "workflow_report",
    ]);
    expect(
      h.events
        .filter((event) => event.type === "run.input.wait")
        .map((event) => event.waiting),
    ).toEqual([true, false]);
    expect((await h.service.list())[0]?.awaitingInput).toEqual([]);

    const followup = await h.service.start({
      ...h.target,
      sessionId: conversation.id,
      content: "Continue this task",
    });
    expect(followup.runId).not.toBe(started.runId);
    await h.settle(followup.runId);
    expect(await h.api.inspect(h.target)).toEqual({
      busy: false,
      outcome: "completed",
      runId: followup.runId,
    });
    expect(await h.api.inspect(h.target, started.runId)).toEqual({
      busy: false,
      outcome: "unknown",
    });
    expect(
      (await h.conversations.get(conversation.id))?.delegateExecution,
    ).toEqual(conversation.delegateExecution);
    expect(
      h.events.some(
        (event) =>
          event.type === "run.started" && event.runId === followup.runId,
      ),
    ).toBe(true);
    await expect(
      h.service.start({
        ...h.target,
        sessionId: conversation.id,
        content: "Change model",
        selection: { ...selection, model: "role-model" },
      }),
    ).rejects.toThrow("snapshot");
    h.disable();
    await expect(
      h.service.start({
        ...h.target,
        sessionId: conversation.id,
        content: "Disabled followup",
      }),
    ).rejects.toThrow("unavailable");
  } finally {
    await h.dispose();
  }
});

test.each(["stop", "owner", "disable"])(
  "native task interaction clears waiting state on %s",
  async (reason) => {
    const h = await harness("question");
    try {
      const started = await h.api.startRole(
        h.target,
        role,
        "Task",
        h.lifetime.signal,
        { workflowTools: ["ask_user_question"] },
      );
      await vi.waitFor(async () =>
        expect(
          (await h.api.inspect(h.target, started.runId)).waitingForInput,
        ).toBe(true),
      );
      if (reason === "stop") await h.api.stop(h.target, started.runId);
      if (reason === "owner") h.lifetime.abort();
      if (reason === "disable") h.disable();
      await vi.waitFor(async () =>
        expect(
          (
            await h.service.inspectScheduledTarget(
              h.target,
              started.runId,
              owner,
            )
          ).busy,
        ).toBe(false),
      );
      expect((await h.service.list())[0]).toMatchObject({
        status: "cancelled",
        awaitingInput: [],
      });
      expect(h.requests).toHaveLength(1);
    } finally {
      await h.dispose();
    }
  },
);

test("native task recovery starts a fresh run with its immutable role and marks the old question uncertain", async () => {
  const h = await harness("question");
  let restored: RunService | undefined;
  try {
    const started = await h.api.startRole(
      h.target,
      role,
      "Task",
      h.lifetime.signal,
      { workflowTools: ["ask_user_question", "workflow_report"] },
    );
    await vi.waitFor(async () =>
      expect((await h.api.inspect(h.target)).waitingForInput).toBe(true),
    );
    const interrupted = (await h.repository.get(
      h.target.sessionId as SessionId,
    ))!;
    expect(interrupted.toolExecution?.dispatched).toEqual(["fixture-call"]);
    // Restore the durable checkpoint captured before the process lost its pending question.
    await h.api.stop(h.target, started.runId);
    await h.settle(started.runId);
    await h.repository.save({
      ...interrupted,
      run: { ...interrupted.run!, status: "interrupted" },
    });
    const conversations = new ConversationService(
      new JsonConversationRepository(h.directory),
    );
    restored = new RunService(
      conversations,
      h.models as never,
      new SessionEventJournal({ list: async () => [], append: async () => {} }),
      () => {},
      h.createAdapter as never,
      h.executor,
      () => h.directory,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      h.available,
      h.available,
    );
    const recovery = await restored.start({
      ...h.target,
      sessionId: interrupted.id,
      content: "Recover this task",
    });
    expect(recovery.runId).not.toBe(started.runId);
    await vi.waitFor(async () =>
      expect(
        (
          await restored!.inspectScheduledTarget(
            h.target,
            recovery.runId,
            owner,
          )
        ).busy,
      ).toBe(false),
    );
    expect(await restored.inspectScheduledTarget(h.target)).toEqual({
      busy: false,
      outcome: "completed",
      runId: recovery.runId,
    });
    const current = (await conversations.get(interrupted.id))!;
    expect(current.delegateExecution).toEqual(interrupted.delegateExecution);
    expect(current.scheduledSource).toEqual(interrupted.scheduledSource);
    expect(current.toolExecution).toBeUndefined();
    const questionResult = current.messages.find(
      (message) =>
        message.role === "tool" && message.toolCallId === "fixture-call",
    );
    expect(JSON.parse(questionResult!.content).error.code).toBe(
      "EXECUTION_UNKNOWN",
    );
    expect(h.requests).toHaveLength(2);
    expect(h.requests[1]?.runId).toBe(recovery.runId);
    expect(h.requests[1]?.tools.map((tool) => tool.id).sort()).toEqual([
      "ask_user_question",
      "read_fixture",
      "workflow_report",
    ]);
  } finally {
    restored?.cancelAll();
    if (restored)
      await vi.waitFor(async () =>
        expect((await restored!.inspectScheduledTarget(h.target)).busy).toBe(
          false,
        ),
      );
    await restored?.closeObservationReplay();
    await h.dispose();
  }
});

test("workflow tool additions reject foreign writes and forbidden capabilities", async () => {
  const h = await harness("report");
  try {
    for (const tool of [
      "write_fixture",
      "spawn_fixture",
      "schedule_fixture",
      "missing",
    ])
      await expect(
        h.api.startRole(h.target, role, "Task", h.lifetime.signal, {
          workflowTools: [tool],
        }),
      ).rejects.toThrow("Workflow tool");
    await expect(
      h.api.startRole(h.target, role, "Task", h.lifetime.signal, {
        workflowTools: ["workflow_report", "workflow_report"],
      }),
    ).rejects.toThrow("Invalid workflow");
    expect(h.requests).toHaveLength(0);
    const started = await h.api.startRole(
      h.target,
      role,
      "Task",
      h.lifetime.signal,
      { workflowTools: ["workflow_report"] },
    );
    await h.settle(started.runId);
    expect(h.report).toHaveBeenCalledOnce();
    expect(h.report).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        sessionId: h.target.sessionId,
        runId: started.runId,
      }),
    );
    expect(h.approvals).toHaveBeenCalledWith(
      expect.objectContaining({ name: "workflow_report" }),
      expect.objectContaining({
        sessionId: h.target.sessionId,
        runId: started.runId,
      }),
    );
    expect(h.write).not.toHaveBeenCalled();
  } finally {
    await h.dispose();
  }
});

test("default read-only task roles receive explicit workflow tools without inheriting writes", async () => {
  const h = await harness("report");
  try {
    const { tools: _tools, ...defaultRole } = role;
    const started = await h.api.startRole(
      h.target,
      defaultRole,
      "Task",
      h.lifetime.signal,
      { workflowTools: ["ask_user_question", "workflow_report"] },
    );
    expect((await h.settle(started.runId)).outcome).toBe("completed");
    const ids = (await h.conversations.get(h.target.sessionId as SessionId))!
      .delegateExecution!.toolIds;
    expect(ids).toEqual(
      expect.arrayContaining([
        "read_fixture",
        "ask_user_question",
        "workflow_report",
      ]),
    );
    expect(ids).not.toContain("write_fixture");
    expect(ids).not.toContain("spawn_fixture");
    expect(ids).not.toContain("schedule_fixture");
    expect(h.report).toHaveBeenCalledOnce();
    expect(h.write).not.toHaveBeenCalled();
    const followup = await h.service.start({
      ...h.target,
      sessionId: h.target.sessionId as SessionId,
      content: "Fix the reported result",
    });
    expect((await h.settle(followup.runId)).outcome).toBe("completed");
    expect(h.report).toHaveBeenCalledTimes(2);
    expect(h.report.mock.calls.map(([, context]) => context.runId)).toEqual([
      started.runId,
      followup.runId,
    ]);
    expect(await h.api.inspect(h.target)).toEqual({
      busy: false,
      outcome: "completed",
      runId: followup.runId,
    });
    await expect(h.api.stop(h.target, started.runId)).rejects.toThrow(
      "scope mismatch",
    );
    h.unregisterReport();
    h.registry.register("foreign", {
      definition: {
        id: "workflow_report",
        title: "Foreign",
        description: "Foreign",
        inputSchema: { type: "object" },
        requiredPermissions: ["pal.storage.write"],
      },
      execute: h.write,
    });
    const replaced = await h.service.start({
      ...h.target,
      sessionId: h.target.sessionId as SessionId,
      content: "Try the replaced tool",
    });
    expect((await h.settle(replaced.runId)).outcome).toBe("failed");
    expect(h.write).not.toHaveBeenCalled();
  } finally {
    await h.dispose();
  }
});

test("implementation and review use the same persisted task workspace across fresh conversations and host restart", async () => {
  const h = await harness("success", true);
  try {
    const implementation = await h.api.startRole(
      h.target,
      role,
      "Implement",
      h.lifetime.signal,
    );
    await h.settle(implementation.runId);
    const reviewTarget = await h.api.prepare!(h.target, "Review", true, {
      taskId: "task",
      workbenchId: "example.workflow.workbench",
      workspace: "git-worktree",
    });
    expect(reviewTarget.sessionId).not.toBe(h.target.sessionId);
    const review = await h.api.startRole(
      reviewTarget,
      { ...role, id: "reviewer", prompt: "REVIEW_POLICY" },
      "Review implementation",
      h.lifetime.signal,
    );
    await vi.waitFor(async () =>
      expect(
        (
          await h.service.inspectScheduledTarget(
            reviewTarget,
            review.runId,
            owner,
          )
        ).busy,
      ).toBe(false),
    );
    const workspace = await realpath(join(h.directory, "workspace-task"));
    expect(
      h.requests.every((request) => request.workspacePath === workspace),
    ).toBe(true);
    expect(await h.api.result!(reviewTarget, review.runId)).toEqual({
      outcome: "completed",
      text: "Exact final role report.",
    });
    const reopened = new ConversationService(
      new JsonConversationRepository(h.directory),
    );
    const restored = new ScheduledWorkspaceService(reopened, () => undefined);
    expect(
      await restored.resolve("project", {
        owner,
        taskId: "task",
        workbenchId: "example.workflow.workbench",
      }),
    ).toEqual({ kind: "git-worktree", path: workspace });
  } finally {
    await h.dispose();
  }
});

test("owner-bound prepare upgrades an idle legacy task to native chat without rewriting history, role or workspace", async () => {
  const h = await harness("stall", true, false);
  try {
    const started = await h.api.startRole(
      h.target,
      role,
      "Legacy task",
      h.lifetime.signal,
    );
    await vi.waitFor(() => expect(h.requests).toHaveLength(1));
    const source = {
      taskId: "task",
      workbenchId: "example.workflow.workbench",
      conversationMode: "native" as const,
    };
    await expect(
      h.api.prepare!(h.target, "Do not rename", false, source),
    ).rejects.toThrow("Stop the current run");
    expect(
      (await h.conversations.get(h.target.sessionId as SessionId))
        ?.scheduledSource?.conversationMode,
    ).toBeUndefined();
    await h.api.stop(h.target, started.runId);
    await h.settle(started.runId);
    await vi.waitFor(async () => {
      expect(
        h.events.some(
          (event) =>
            event.type === "run.cancelled" && event.runId === started.runId,
        ),
      ).toBe(true);
      expect(
        (await h.repository.get(h.target.sessionId as SessionId))?.run?.status,
      ).toBe("cancelled");
      expect((await h.api.inspect(h.target, started.runId)).busy).toBe(false);
    });
    const legacy = (await h.conversations.get(
      h.target.sessionId as SessionId,
    ))!;
    expect(await h.repository.get(legacy.id)).toEqual(legacy);
    await expect(
      h.service.bindScheduledSource(legacy.id, {
        ...legacy.scheduledSource!,
        ...source,
        owner: "foreign",
      }),
    ).rejects.toThrow("another scheduled task");
    expect(
      await h.api.prepare!(h.target, "Do not rename", false, source),
    ).toEqual(h.target);
    const migrated = (await h.conversations.get(legacy.id))!;
    // Every repository save rotates the storage generation, including metadata-only migration.
    expect(migrated.run!.checkpointRevision).toEqual(expect.any(String));
    expect(migrated.run!.checkpointRevision).not.toBe(
      legacy.run!.checkpointRevision,
    );
    expect(migrated).toEqual({
      ...legacy,
      run: {
        ...legacy.run!,
        checkpointRevision: migrated.run!.checkpointRevision,
      },
      scheduledSource: {
        ...legacy.scheduledSource!,
        conversationMode: "native",
      },
    });
    expect(migrated.delegateExecution?.toolIds).toEqual(["read_fixture"]);
    await expect(
      h.api.prepare!(h.target, "Downgrade", false, {
        taskId: source.taskId,
        workbenchId: source.workbenchId,
      }),
    ).rejects.toThrow("presentation mode");
    const reopened = new ConversationService(
      new JsonConversationRepository(h.directory),
    );
    expect(await reopened.get(legacy.id)).toEqual(migrated);
  } finally {
    await h.dispose();
  }
});

test("native presentation migration cannot race a role start reservation", async () => {
  const h = await harness("stall", false, false);
  try {
    const profile = await h.models.resolve("profile");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.models.resolve.mockImplementationOnce(async () => {
      await gate;
      return profile;
    });
    const launch = h.api.startRole(h.target, role, "Task", h.lifetime.signal);
    try {
      await vi.waitFor(() => expect(h.models.resolve).toHaveBeenCalledTimes(2));
      await expect(
        h.api.prepare!(h.target, "Task", false, {
          taskId: "task",
          workbenchId: "example.workflow.workbench",
          conversationMode: "native",
        }),
      ).rejects.toThrow("already starting");
      expect(
        (await h.conversations.get(h.target.sessionId as SessionId))
          ?.scheduledSource?.conversationMode,
      ).toBeUndefined();
    } finally {
      release();
    }
    const started = await launch;
    await h.api.stop(h.target, started.runId);
    await h.settle(started.runId);
  } finally {
    await h.dispose();
  }
});

test.each(["stop", "signal", "owner", "disable"])(
  "independent role runs stop on %s and reject forged ownership/run IDs",
  async (reason) => {
    const h = await harness("stall");
    try {
      const signal = new AbortController();
      const started = await h.api.startRole(
        h.target,
        role,
        "Task",
        signal.signal,
      );
      await vi.waitFor(() => expect(h.requests.length).toBe(1));
      expect(await h.api.result!(h.target, started.runId)).toEqual({
        outcome: "running",
        text: "",
      });
      await expect(
        h.service.stopScheduledRun("another-owner", h.target, started.runId),
      ).rejects.toThrow("owned");
      await expect(
        h.service.scheduledRunResult("another-owner", h.target, started.runId),
      ).rejects.toThrow("owned");
      await expect(
        h.service.inspectScheduledTarget(
          h.target,
          started.runId,
          "another-owner",
        ),
      ).rejects.toThrow("owned");
      await expect(
        h.api.stop(
          { ...h.target, authorizationProjectId: "other" },
          started.runId,
        ),
      ).rejects.toThrow();
      await expect(h.api.stop(h.target, "different-run")).rejects.toThrow(
        "scope mismatch",
      );
      if (reason === "stop") await h.api.stop(h.target, started.runId);
      if (reason === "signal") signal.abort();
      if (reason === "owner") h.lifetime.abort();
      if (reason === "disable") h.disable();
      await vi.waitFor(async () =>
        expect(
          (await h.conversations.get(h.target.sessionId as SessionId))?.run
            ?.status,
        ).toBe("cancelled"),
      );
      expect(
        await h.service.scheduledRunResult(owner, h.target, started.runId),
      ).toEqual({ outcome: "cancelled", text: "" });
      await h.service.stopScheduledRun(owner, h.target, started.runId);
    } finally {
      await h.dispose();
    }
  },
);

test.each(["duration", "steps", "tokens"])(
  "role %s limits terminate through the actual Agent engine",
  async (limit) => {
    const h = await harness(
      limit === "duration"
        ? "stall"
        : limit === "tokens"
          ? "tokens"
          : "success",
    );
    try {
      const limits =
        limit === "duration"
          ? { maxDurationMs: 100 }
          : limit === "steps"
            ? { maxSteps: 1 }
            : { maxTokens: 1 };
      const started = await h.api.startRole(
        h.target,
        { ...role, limits },
        "Task",
        h.lifetime.signal,
      );
      expect((await h.settle(started.runId)).outcome).toBe("failed");
      const conversation = await h.conversations.get(
        h.target.sessionId as SessionId,
      );
      expect(conversation?.run?.error).toMatch(
        limit === "duration"
          ? /最长运行时间/
          : limit === "steps"
            ? /RUN_STEP_BUDGET_EXCEEDED/
            : /RUN_TOKEN_BUDGET_EXCEEDED/,
      );
    } finally {
      await h.dispose();
    }
  },
);

test("role launch rejects unavailable policies, unowned sessions, and concurrent/repeated starts", async () => {
  const h = await harness("stall");
  try {
    await expect(
      h.api.startRole(
        h.target,
        { ...role, tools: ["spawn_fixture"] },
        "Task",
        h.lifetime.signal,
      ),
    ).rejects.toThrow("not available");
    await expect(
      h.api.startRole(
        h.target,
        { ...role, limits: { maxSteps: -1 } },
        "Task",
        h.lifetime.signal,
      ),
    ).rejects.toThrow("Invalid");
    await expect(
      h.api.startRole(
        h.target,
        { ...role, selection: { ...selection, profileId: "external" } },
        "Task",
        h.lifetime.signal,
      ),
    ).rejects.toThrow("External Agent");
    await expect(
      h.api.startRole(
        h.target,
        { ...role, selection: { ...selection, model: "missing" } },
        "Task",
        h.lifetime.signal,
      ),
    ).rejects.toThrow();
    await expect(
      h.service.startScheduledRole(
        "another-owner",
        h.target,
        role,
        "Task",
        h.lifetime.signal,
      ),
    ).rejects.toThrow("unavailable");
    const ordinary = await h.conversations.create("independent");
    await expect(
      h.api.startRole(
        { ...h.target, sessionId: ordinary.id },
        role,
        "Task",
        h.lifetime.signal,
      ),
    ).rejects.toThrow("owned");
    const launch = h.api.startRole(h.target, role, "Task", h.lifetime.signal);
    await expect(
      h.api.startRole(h.target, role, "competing task", h.lifetime.signal),
    ).rejects.toThrow("already starting");
    const started = await launch;
    await h.api.stop(h.target, started.runId);
    await h.settle(started.runId);
  } finally {
    await h.dispose();
  }
});

test("released task workspaces reject new role execution while retaining owner-bound inspection", async () => {
  const h = await harness("success", true);
  try {
    const conversation = await h.conversations.get(
      h.target.sessionId as SessionId,
    );
    if (!conversation?.scheduledSource?.workspace)
      throw new Error("Task workspace missing");
    await h.conversations.setScheduledSource(conversation.id, {
      ...conversation.scheduledSource,
      workspace: { ...conversation.scheduledSource.workspace, released: true },
    });
    await expect(
      h.api.startRole(h.target, role, "Task", h.lifetime.signal),
    ).rejects.toThrow("released");
    expect(
      await h.service.scheduledTaskWorkspace(owner, h.target),
    ).toMatchObject({ released: true });
    expect(await h.api.result!(h.target, "missing-run")).toEqual({
      outcome: "unknown",
      text: "",
    });
  } finally {
    await h.dispose();
  }
});

test.each(["signal", "disable"])(
  "revocation during model validation prevents role execution (%s)",
  async (reason) => {
    const h = await harness();
    try {
      const profile = await h.models.resolve("profile");
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      // Resolution 1 builds the policy; 2 validates it; 3 is RunStartService's own validation.
      h.models.resolve
        .mockResolvedValueOnce(profile)
        .mockResolvedValueOnce(profile)
        .mockImplementationOnce(async () => {
          await gate;
          return profile;
        });
      const controller = new AbortController();
      const launch = h.api.startRole(h.target, role, "Task", controller.signal);
      const rejected = expect(launch).rejects.toThrow();
      await vi.waitFor(() => expect(h.models.resolve).toHaveBeenCalledTimes(4));
      if (reason === "signal") controller.abort();
      else h.disable();
      release();
      await rejected;
      expect(h.createAdapter).not.toHaveBeenCalled();
      expect(h.requests).toHaveLength(0);
      const conversation = await h.conversations.get(
        h.target.sessionId as SessionId,
      );
      expect(conversation?.delegateExecution?.prompt).toBe(role.prompt);
      expect(conversation?.run).toBeUndefined();
    } finally {
      await h.dispose();
    }
  },
);

test("native worktree execution uses ordinary tools without persisting a restricted role", async () => {
  const h = await harness("success", true);
  try {
    const started = await h.api.startRole(
      h.target,
      { ...role, tools: "inherit" },
      "Native worktree task",
      h.lifetime.signal,
      {
        nativeExecution: true,
        workflowTools: ["ask_user_question"],
        attachmentIds: [h.attachment.id],
      },
    );
    expect((await h.settle(started.runId)).outcome).toBe("completed");
    const conversation = (await h.conversations.get(
      h.target.sessionId as SessionId,
    ))!;
    expect(conversation.delegateExecution).toBeUndefined();
    expect(conversation.messages[0]!.content).toContain(role.prompt);
    expect(conversation.messages[0]!.attachments).toHaveLength(1);
    expect(
      h.requests[0]!.tools.some((tool) => tool.id === "write_fixture"),
    ).toBe(true);
  } finally {
    await h.dispose();
  }
});

test("native execution cannot silently discard restricted role policy", async () => {
  for (const isolated of [false, true]) {
    const h = await harness("success", isolated);
    try {
      await expect(
        h.api.startRole(h.target, role, "Task", h.lifetime.signal, {
          nativeExecution: true,
          workflowTools: [],
        }),
      ).rejects.toThrow("unrestricted native worktree");
      expect(
        (await h.conversations.get(h.target.sessionId as SessionId))!.run,
      ).toBeUndefined();
    } finally {
      await h.dispose();
    }
  }
});

test("native worktrees start external agents through the ordinary connection runtime", async () => {
  const h = await harness("success", true);
  try {
    const target = {
      ...h.target,
      selection: { ...selection, profileId: "external" },
    };
    const started = await h.api.startRole(
      target,
      { ...role, tools: "inherit" },
      "External task",
      h.lifetime.signal,
      { nativeExecution: true, workflowTools: ["ask_user_question"] },
    );
    expect((await h.settle(started.runId)).outcome).toBe("completed");
    expect(h.externalRuntime).toHaveBeenCalledWith(
      "external",
      expect.objectContaining({
        sessionId: target.sessionId,
        content: expect.stringContaining(role.prompt),
      }),
    );
    expect(
      (await h.conversations.get(target.sessionId as SessionId))!
        .delegateExecution,
    ).toBeUndefined();
  } finally {
    await h.dispose();
  }
});
