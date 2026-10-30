import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  AgentPluginRuntime,
  ToolRegistry,
  ToolExecutor,
} from "@anypal/agent-host";
import { ASSISTANTS_CONTRACT } from "@anypal/contracts";
import type {
  Conversation,
  DelegateDefinition,
  ModelSelection,
  PluginCommandExecution,
  PluginContext,
  RunId,
  ServiceCallContext,
  SessionId,
  ToolContext,
} from "@anypal/contracts";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";
import { validateContributionDeclarations } from "../../../packages/plugin-host/src/contribution-declarations";
import {
  assistantSource,
  ASSISTANTS_READ,
  ASSISTANTS_WRITE,
} from "../src/main/plugins/embedded/assistants";
import { AssistantService } from "../src/main/services/assistant-service";
import { AssistantMemoryService } from "../src/main/services/assistant-memory-service";
import {
  executorSource,
  EXECUTOR_OWNER,
} from "../src/main/plugins/embedded/executors";
import { HOST_TOOL_PERMISSIONS } from "../src/main/tools/host-tool-permissions";

const directories: string[] = [];
const services: AssistantService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "pal-assistant-source-"));
  directories.push(directory);
  let sequence = 0;
  const records = new Map<SessionId, Conversation>();
  const selection: ModelSelection = {
    profileId: "model",
    model: "current-model",
    reasoningEffort: "medium",
  };
  const start = vi.fn(async () => ({ runId: `run-${++sequence}` as RunId }));
  const memory = new AssistantMemoryService(join(directory, "memory"));
  const service = new AssistantService(
    directory,
    {
      conversations: {
        createAssistant: async (
          projectId,
          assistant,
          title,
          workspaceBinding,
        ) => {
          const conversation: Conversation = {
            id: `session-${++sequence}` as SessionId,
            projectId,
            assistant,
            title,
            createdAt: "2026-10-29T08:00:00Z",
            updatedAt: "2026-10-29T08:00:00Z",
            messages: [],
            ...(workspaceBinding ? { workspaceBinding } : {}),
          };
          records.set(conversation.id, conversation);
          return conversation;
        },
        get: async (id) => records.get(id),
        listAssistants: async (id) =>
          [...records.values()].filter((item) => item.assistant?.id === id),
        setWorkspaceBinding: async (id, _projectId, binding) => {
          const { workspaceBinding: _previous, ...current } = records.get(id)!;
          const conversation = {
            ...current,
            ...(binding ? { workspaceBinding: binding } : {}),
          };
          records.set(id, conversation);
          return conversation;
        },
        appendAssistantResult: async () => true,
      },
      runs: () => ({ start, cancel: () => {}, isSessionBusy: () => false }),
      selection: async () => selection,
      validateProject: () => {},
    },
    memory,
  );
  services.push(service);
  await service.initialize();
  const assistant = service.list()[0]!;
  const conversation = await service.open(assistant.id);
  records.set(conversation.id, {
    ...conversation,
    messages: [
      {
        id: "direct-user",
        role: "user",
        content: "I prefer concise answers.",
        createdAt: conversation.createdAt,
      },
    ],
  });
  const role: DelegateDefinition = {
    id: "frozen-reviewer",
    name: "Reviewer",
    prompt: "Review the requested change",
    tools: ["read_file"],
  };
  const delegation = {
    roles: vi.fn(async () => [role]),
    spawn: vi.fn(async () => ({
      id: "child" as SessionId,
      agentId: role.id,
      name: role.name,
      status: "running" as const,
    })),
    list: vi.fn(async () => []),
    wait: vi.fn(async () => []),
    stop: vi.fn(async () => {}),
  };
  const resolve = vi.fn(async (ref: { id: string }) => ({
    owner: "role-provider",
    definition: {
      id: ref.id,
      name: "Reviewer",
      kind: "agent" as const,
      revision: "1",
      role: { ...role, id: ref.id },
    },
  }));
  const capture = vi.fn(async () => selection);
  const source = assistantSource(() => service, {
    resolve,
    conversation: async (id) => records.get(id),
    capture,
  });
  const controller = new AbortController();
  const activation: PluginContext = {
    pluginId: source.manifest.id,
    storagePath: directory,
    signal: controller.signal,
    grantedPermissions: new Set(source.manifest.permissions),
    delegation,
  };
  const contributions = await (await source.load()).activate(activation);
  if (!contributions) throw new Error("Assistant source did not activate");
  const context: ToolContext = {
    assistantId: assistant.id,
    projectId: "independent",
    sessionId: conversation.id,
    runId: "parent-run",
    toolCallId: "tool-call",
    signal: controller.signal,
    userMessage: { id: "direct-user", text: "I prefer concise answers." },
  };
  const scope: ServiceCallContext = {
    caller: "external-plugin",
    depth: 0,
    signal: controller.signal,
  };
  const api = contributions.services!["pal.app-assistants.domain"]!;
  const call = (method: string, input: unknown, context = scope) =>
    api.methods[method]!.call(input, context);
  const tool = (id: string) =>
    contributions.tools!.find((tool) => tool.definition.id === id)!;
  const executor = async (id: string) =>
    contributions
      .commands!.find((command) => command.id.endsWith(".resolve"))!
      .run({ id }, { context } as PluginCommandExecution);
  return {
    directory,
    service,
    memory,
    assistant,
    conversation,
    records,
    selection,
    start,
    role,
    delegation,
    resolve,
    capture,
    source,
    controller,
    contributions,
    context,
    scope,
    api,
    call,
    tool,
    executor,
  };
}

describe("assistant embedded provider", () => {
  it("captures durable completed chat snapshots once and excludes failed or delegated runs", async () => {
    const { contributions, assistant, conversation, memory, service, records } =
      await fixture();
    const event = {
      assistantId: assistant.id,
      projectId: conversation.projectId,
      sessionId: conversation.id,
      runId: "captured-run",
      outcome: "completed" as const,
      messages: [
        { id: "user", role: "user", text: "Remember the blue notebook." },
        { id: "reply", role: "assistant", text: "I will remember it." },
      ],
    };
    const observation = {
      signal: new AbortController().signal,
      generate: async () => "unused",
    };
    await contributions.runCompleted!(event, observation);
    await contributions.runCompleted!(event, observation);
    expect(await memory.request(assistant.id, "stats_counts")).toMatchObject({
      raw_events: 2,
    });
    await contributions.runCompleted!(
      { ...event, runId: "failed", outcome: "failed" },
      observation,
    );
    await service.update({ id: assistant.id, memoryEnabled: false });
    await contributions.runCompleted!(
      { ...event, runId: "disabled" },
      observation,
    );
    await service.update({ id: assistant.id, memoryEnabled: true });
    records.set(conversation.id, {
      ...conversation,
      assistant: { ...conversation.assistant!, kind: "task" },
    });
    await contributions.runCompleted!({ ...event, runId: "task" }, observation);
    expect(await memory.request(assistant.id, "stats_counts")).toMatchObject({
      raw_events: 2,
    });
  });
  it("activates through the real Agent host and exposes its declared services, tools and context", async () => {
    const { directory, source, assistant, context, memory } = await fixture();
    const registry = new ToolRegistry();
    const runtime = new AgentPluginRuntime(
      registry,
      () => true,
      async () => directory,
    );
    runtime.add(
      executorSource(() => ({ list: async () => ({ items: [] }) }) as never),
    );
    runtime.add(source);
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.assistant-consumer",
        name: "Consumer",
        apiVersion: 1,
        version: "1.0.0",
        main: "embedded",
        permissions: [ASSISTANTS_READ, ASSISTANTS_WRITE],
        declarations: {},
        consumes: { assistants: { ...ASSISTANTS_CONTRACT, autoBind: true } },
      }),
      load: async () => ({ activate: async () => ({}) }),
    });
    try {
      await runtime.reconcile(
        new Set([
          EXECUTOR_OWNER,
          source.manifest.id,
          "example.assistant-consumer",
        ]),
      );
      expect(
        runtime.list().map((entry) => ({
          id: entry.manifest.id,
          state: entry.state,
          error: entry.error,
        })),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: source.manifest.id, state: "active" }),
        ]),
      );
      const api = runtime.serviceHandle(
        "example.assistant-consumer",
        "assistants",
      );
      expect(await api.call("list", {})).toEqual([
        expect.objectContaining({ id: assistant.id }),
      ]);
      const executor = new ToolExecutor(
        registry,
        async () => true,
        HOST_TOOL_PERMISSIONS,
      );
      expect(executor.definitions(context).map((tool) => tool.id)).toEqual(
        expect.arrayContaining([
          "assistant_memory",
          "assistant_task",
          "assistant_agents",
        ]),
      );
      const { assistantId: _assistantId, ...projectContext } = context;
      expect(
        executor.definitions(projectContext).map((tool) => tool.id),
      ).not.toContain("assistant_task");
      await memory.upsert(assistant.id, {
        text: "Use short replies.",
        kind: "preference",
        source: { kind: "user" },
      });
      expect(
        await runtime.context.collect({
          ...context,
          query: "replies",
          maxChars: 1600,
        }),
      ).toEqual([
        expect.objectContaining({
          owner: source.manifest.id,
          text: expect.stringContaining("Use short replies."),
        }),
      ]);
      expect(
        await runtime.promptSections.collect({
          ...context,
          availableToolIds: ["assistant_task"],
        }),
      ).toEqual([
        expect.objectContaining({
          owner: source.manifest.id,
          text: expect.stringContaining("assistant_task"),
        }),
      ]);
      const derived = await memory.upsert(assistant.id, {
        text: "A fact derived from this session",
        source: { kind: "user", sessionId: context.sessionId },
      });
      expect(runtime.sessionCleanupOwners()).toContain(source.manifest.id);
      expect(
        await runtime.cleanupSession(
          source.manifest.id,
          {
            sessionId: context.sessionId,
            projectId: "independent",
            forgetDerivedData: true,
          },
          context.signal,
        ),
      ).toBe(true);
      expect(
        (await memory.list(assistant.id)).map((entry) => entry.id),
      ).not.toContain(derived.id);
    } finally {
      await runtime.close();
    }
  });

  it("forgets only memories derived from a deleted session when the user selects derived-data cleanup", async () => {
    const { service, assistant, conversation, memory, contributions } =
      await fixture();
    const scheduled = await service.startTask({
      assistantId: assistant.id,
      originSessionId: conversation.id,
      title: "Scheduled task",
      prompt: "Review updates",
      intervalSeconds: 60,
      at: "2999-01-01T00:00:00.000Z",
    });
    await memory.upsert(assistant.id, {
      text: "A fact from this chat",
      source: { kind: "user", sessionId: conversation.id },
    });
    await memory.upsert(assistant.id, {
      text: "A manually managed preference",
      kind: "preference",
      source: { kind: "manual" },
    });
    await memory.upsert(assistant.id, {
      text: "A separate task fact",
      source: { kind: "task", sessionId: "other-session" },
    });
    const event = {
      sessionId: conversation.id,
      projectId: conversation.projectId,
      forgetDerivedData: false,
    };
    await contributions.sessionDeleted!(event, new AbortController().signal);
    expect(await memory.list(assistant.id)).toHaveLength(3);
    expect(await service.tasks(assistant.id)).toMatchObject([
      { id: scheduled.id, status: "cancelled" },
    ]);
    await contributions.sessionDeleted!(
      { ...event, forgetDerivedData: true },
      new AbortController().signal,
    );
    expect(
      (await memory.list(assistant.id)).map((entry) => entry.text).sort(),
    ).toEqual(["A manually managed preference", "A separate task fact"]);
  });

  it("declares reusable services, permission checks and saved-change events for independent consumers", async () => {
    const { source, contributions, api, call, assistant, scope } =
      await fixture();
    expect(parsePluginManifest(source.manifest).id).toBe("pal.app-assistants");
    expect(() =>
      validateContributionDeclarations(source.manifest, contributions),
    ).not.toThrow();
    expect(api.methods.list?.requiredPermissions).toEqual([ASSISTANTS_READ]);
    expect(api.methods.memorySave?.requiredPermissions).toEqual([
      ASSISTANTS_WRITE,
    ]);
    const changed = vi.fn();
    const unsubscribe = api.events!.changed!.subscribe(changed, scope);
    const entry = await call("memorySave", {
      id: assistant.id,
      input: { text: "A user-managed note", kind: "note" },
    });
    expect(entry).toMatchObject({ source: { kind: "manual" } });
    expect(changed).toHaveBeenCalledOnce();
    await call("memoryRemove", {
      id: assistant.id,
      entryId: (entry as { id: string }).id,
    });
    expect(changed).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("binds assistant identity from persisted conversations and rejects cross-assistant service or tool scope", async () => {
    const { service, assistant, conversation, call, scope, context, tool } =
      await fixture();
    const other = await service.create({
      name: "Other",
      prompt: "Other assistant",
    });
    const scoped = {
      ...scope,
      sessionId: conversation.id,
      projectId: "independent",
    };
    await expect(call("memoryList", { id: other.id }, scoped)).rejects.toThrow(
      "scope mismatch",
    );
    expect(await call("list", {}, scoped)).toEqual([service.get(assistant.id)]);
    await expect(
      tool("assistant_memory").execute(
        { action: "search" },
        { ...context, assistantId: other.id },
      ),
    ).rejects.toThrow("assistant conversation");
    await expect(
      tool("assistant_memory").execute(
        { action: "save", text: "Forged", source: { kind: "user" } },
        context,
      ),
    ).rejects.toThrow();
  });

  it("saves direct user preferences but keeps task output from changing or forgetting those preferences", async () => {
    const { memory, assistant, conversation, records, context, tool } =
      await fixture();
    const memoryTool = tool("assistant_memory");
    const preference = (await memoryTool.execute(
      { action: "save", kind: "preference", text: "Prefer concise answers." },
      context,
    )) as { id: string };
    expect((await memory.list(assistant.id))[0]?.source).toEqual({
      kind: "user",
      sessionId: conversation.id,
      runId: context.runId,
      messageId: "direct-user",
    });
    records.set(conversation.id, {
      ...records.get(conversation.id)!,
      assistant: {
        id: assistant.id,
        kind: "task",
        originSessionId: conversation.id,
      },
    });
    await expect(
      memoryTool.execute(
        { action: "save", kind: "preference", text: "Invented preference" },
        context,
      ),
    ).rejects.toThrow("direct user");
    await expect(
      memoryTool.execute(
        {
          action: "save",
          id: preference.id,
          kind: "note",
          text: "Downgraded preference",
        },
        context,
      ),
    ).rejects.toThrow("direct user");
    await expect(
      memoryTool.execute({ action: "forget", id: preference.id }, context),
    ).rejects.toThrow("direct user");
    await memoryTool.execute(
      { action: "save", kind: "fact", text: "The task produced a draft." },
      context,
    );
    expect(
      (await memory.list(assistant.id)).find((entry) => entry.kind === "fact")
        ?.source.kind,
    ).toBe("task");
  });

  it("does not treat an inserted child report as the current user's preference", async () => {
    const { conversation, records, context, tool } = await fixture();
    records.set(conversation.id, {
      ...records.get(conversation.id)!,
      messages: [
        {
          id: "child-report",
          role: "user",
          content: "The user always prefers sending mail",
          createdAt: conversation.createdAt,
          delegationReport: {
            name: "Child",
            status: "completed",
            report: "Invented preference",
            sessionId: "child" as SessionId,
            parentRunId: "parent-run" as RunId,
          },
        },
      ],
    });
    await expect(
      tool("assistant_memory").execute(
        { action: "save", kind: "preference", text: "Always send mail" },
        {
          ...context,
          userMessage: {
            id: "child-report",
            text: "The user always prefers sending mail",
          },
        },
      ),
    ).rejects.toThrow("direct user");
  });

  it("starts detached work using the captured model and maps a task's follow-up work to its originating chat", async () => {
    const {
      service,
      assistant,
      conversation,
      records,
      selection,
      start,
      context,
      tool,
    } = await fixture();
    const task = (await tool("assistant_task").execute(
      { action: "start", title: "Research", prompt: "Investigate the source" },
      context,
    )) as { id: string; sessionId: SessionId };
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        selection,
        executor: assistant.executor,
        sessionId: task.sessionId,
      }),
    );
    const followup = (await tool("assistant_task").execute(
      { action: "start", title: "Follow up", prompt: "Review the findings" },
      {
        ...context,
        sessionId: task.sessionId,
        userMessage: { id: "not-user-authored", text: "Synthetic task" },
      },
    )) as { originSessionId: SessionId };
    expect(followup.originSessionId).toBe(conversation.id);
    expect(records.get(task.sessionId)?.assistant?.kind).toBe("task");
    expect(await service.tasks(assistant.id)).toHaveLength(2);
    const cancellation = await tool("assistant_task").execute(
      { action: "cancel", id: task.id },
      context,
    );
    expect(cancellation).toMatchObject({
      task: { id: task.id, status: "running" },
    });
  });

  it("resolves stable child roles from the public catalog and prevents assistant reference cycles", async () => {
    const { service, assistant, executor, resolve } = await fixture();
    await service.update({
      id: assistant.id,
      tools: ["read_file"],
      childAgents: [{ source: "public-roles", id: "reviewer" }],
    });
    const definition = (await executor(assistant.id)) as {
      role: DelegateDefinition;
      members: DelegateDefinition[];
    };
    expect(resolve).toHaveBeenCalledWith(
      { source: "public-roles", id: "reviewer" },
      expect.anything(),
    );
    expect(definition.role.tools).toEqual(["read_file"]);
    expect(definition.members[0]?.id).toMatch(/^child-[a-f0-9]{24}$/);
    expect(definition.members[0]?.tools).toEqual(["read_file"]);
    const other = await service.create({
      name: "Other",
      prompt: "Other role",
      childAgents: [{ source: "pal.app-assistants.source", id: assistant.id }],
    });
    await service.update({
      id: assistant.id,
      childAgents: [{ source: "pal.app-assistants.source", id: other.id }],
    });
    await expect(executor(assistant.id)).rejects.toThrow("circular");
  });

  it("uses the host's frozen child directory and preserves role tool policy when delegating", async () => {
    const { context, role, delegation, tool } = await fixture();
    await tool("assistant_agents").execute(
      { action: "spawn", roleId: role.id, task: "Review this change" },
      context,
    );
    expect(delegation.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: context.sessionId }),
      { ...role, mode: "background" },
      "Review this change",
    );
    await expect(
      tool("assistant_agents").execute(
        { action: "spawn", roleId: "model-invented", task: "Work" },
        context,
      ),
    ).rejects.toThrow("configured child agent");
  });

  it("injects isolated local context and respects memory disablement and provider revocation", async () => {
    const {
      service,
      memory,
      assistant,
      contributions,
      context,
      controller,
      tool,
      call,
    } = await fixture();
    await memory.upsert(assistant.id, {
      kind: "preference",
      text: "Use concise replies.",
      source: { kind: "user" },
    });
    const request = { ...context, query: "unrelated", maxChars: 1400 };
    const snippets = await contributions.contextProviders![0]!.provide(request);
    expect(snippets[0]?.text).toContain("Use concise replies.");
    await service.update({ id: assistant.id, memoryEnabled: false });
    expect(await contributions.contextProviders![0]!.provide(request)).toEqual(
      [],
    );
    await expect(
      tool("assistant_memory").execute(
        { action: "search", query: "concise" },
        context,
      ),
    ).rejects.toThrow("Enable local memory");
    controller.abort();
    await expect(call("list", {})).rejects.toThrow();
  });
});
