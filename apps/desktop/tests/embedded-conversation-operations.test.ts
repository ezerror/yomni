import {
  executorSource,
  EXECUTOR_OWNER,
} from "../src/main/plugins/embedded/executors";
import { expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";
import { AgentPluginRuntime, ToolRegistry } from "@anypal/agent-host";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  CONVERSATION_CATALOG_CONTRACT,
  CONVERSATION_OPERATIONS_CONTRACT,
  type Conversation,
  type ConversationCatalogEvent,
  type PluginContext,
  type SessionId,
  type AssistantSummary,
} from "@anypal/contracts";
import {
  CONVERSATION_READ,
  CONVERSATION_OWNER,
} from "../src/main/plugins/embedded/conversation-operations";
import { conversationProviderSource } from "../src/main/plugins/embedded/conversations";
import {
  appShellSource,
  APP_SHELL_OWNER,
} from "../src/main/plugins/embedded/app-shell";
import { projectsSource } from "../src/main/plugins/embedded/projects";
import { ProjectService } from "../src/main/projects/project-service";
import { ConversationService } from "../src/main/services/conversation-service";
import { AssistantService } from "../src/main/services/assistant-service";
import { AssistantMemoryService } from "../src/main/services/assistant-memory-service";
import { assistantSource } from "../src/main/plugins/embedded/assistants";

it("routes the shell and external conversation observers through declared project and conversation providers", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "pal-embedded-conversations-"),
  );
  const sessionId = "aee48aaf-974c-4bd4-9b93-56e77809a18b" as SessionId;
  const initial: Conversation = {
    id: sessionId,
    projectId: "default",
    title: "Before",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    messages: [],
  };
  const stored = new Map<SessionId, Conversation>([[sessionId, initial]]);
  const save = vi.fn(async (value: Conversation) => {
    stored.set(value.id, structuredClone(value));
  });
  const conversations = new ConversationService({
    list: async () => [...stored.values()],
    get: async (id) => stored.get(id) ?? null,
    save,
  });
  let observers = 0;
  const onChanged = conversations.onChanged.bind(conversations);
  vi.spyOn(conversations, "onChanged").mockImplementation((listener) => {
    observers++;
    const dispose = onChanged(listener);
    return () => {
      observers--;
      dispose();
    };
  });
  const ensure = vi.fn(async (path: string) => path);
  const saveProject = vi.fn(async () => {});
  const projects = new ProjectService(
    { load: async (initial) => initial, save: saveProject },
    "/workspace",
    {
      ensure,
      resolve: async (path) => path,
      create: async (parent, name) => `${parent}/${name}`,
      basename: (path) => path.split("/").at(-1)!,
      samePath: (a, b) => a === b,
    },
  );
  await projects.initialize();
  await projects.importDirectory("/removable");
  const removableId = projects.snapshot().activeId;
  const projectProvider = projectsSource(projects, {
    listOpeners: () => [],
    openProjectWith: async () => true,
    revealPath: async () => "",
    remove: (id) => projects.remove(id),
  });
  const conversationProvider = conversationProviderSource({
    conversations,
    attachments: {
      clone: async () => {
        throw new Error("unused");
      },
      remove: async () => {},
    },
    historyIndex: { search: async () => null },
    runs: () => ({
      deleteSession: async () => {},
      deleteMessageTurn: async () => {
        throw new Error("unused");
      },
    }),
  });
  const notifications: { alias: string; value: unknown }[] = [];
  const assistants = new AssistantService(
    join(directory, "assistants"),
    {
      conversations,
      runs: () => ({
        start: async () => {
          throw new Error("unused");
        },
        cancel: () => {},
        isSessionBusy: () => false,
      }),
      selection: async () => ({
        profileId: "test",
        model: "test",
        reasoningEffort: "medium",
      }),
      validateProject: (id) => {
        projects.get(id);
      },
    },
    new AssistantMemoryService(join(directory, "memory")),
  );
  await assistants.initialize();
  const assistantProvider = assistantSource(() => assistants, {
    conversation: (id) => conversations.get(id),
    resolve: async () => {
      throw new Error("unused");
    },
  });
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => directory,
  );
  runtime.add(
    executorSource(() => ({ list: async () => ({ items: [] }) }) as never),
  );
  runtime.add(projectProvider);
  runtime.add(assistantProvider);
  runtime.add(conversationProvider.source);
  runtime.add(
    appShellSource((alias, value) => notifications.push({ alias, value })),
  );
  let handles: PluginContext["services"];
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.observer",
      name: "Observer",
      apiVersion: 1,
      version: "1.0.0",
      main: "embedded",
      permissions: [CONVERSATION_READ],
      declarations: {},
      consumes: {
        conversations: { ...CONVERSATION_CATALOG_CONTRACT, autoBind: true },
        edits: {
          ...CONVERSATION_OPERATIONS_CONTRACT,
          autoBind: true,
          optional: true,
        },
      },
    }),
    async load() {
      return {
        async activate(context) {
          handles = context.services;
        },
      };
    },
  });
  const wanted = new Set([
    EXECUTOR_OWNER,
    projectProvider.manifest.id,
    assistantProvider.manifest.id,
    CONVERSATION_OWNER,
    APP_SHELL_OWNER,
    "example.observer",
  ]);
  try {
    await runtime.reconcile(wanted);
    expect(
      runtime.list().every((entry) => entry.state === "active"),
      JSON.stringify(runtime.list()),
    ).toBe(true);
    const assistantApi = runtime.serviceHandle(APP_SHELL_OWNER, "assistants");
    const library = (await assistantApi.call(
      "list",
      {},
    )) as readonly AssistantSummary[];
    expect(library).toHaveLength(1);
    await assistantApi.call("update", {
      id: library[0]!.id,
      name: "Personal assistant",
    });
    await vi.waitFor(() =>
      expect(notifications).toContainEqual({ alias: "assistants", value: {} }),
    );
    expect(
      Object.values(conversationProvider.source.manifest.provides!)
        .map((service) => service.contract)
        .sort(),
    ).toEqual([
      "pal.conversations.catalog",
      "pal.conversations.events",
      "pal.conversations.history",
      "pal.conversations.operations",
    ]);
    const read = handles!.conversations!;
    const list = conversations.list.bind(conversations);
    vi.spyOn(conversations, "list").mockImplementationOnce(
      async (projectId) => {
        await new Promise((resolve) => setTimeout(resolve, 6000));
        return list(projectId);
      },
    );
    vi.useFakeTimers();
    try {
      const slow = read.call(
        "list",
        { projectId: "default" },
        { projectId: "default" },
      );
      const checked = expect(slow).resolves.toEqual([initial]);
      await vi.advanceTimersByTimeAsync(6001);
      await checked;
    } finally {
      vi.useRealTimers();
    }

    expect(handles!.edits).toBeUndefined();
    const write = runtime.serviceHandle(
      APP_SHELL_OWNER,
      "conversationOperations",
      "default",
    );
    expect(
      await read.call("get", { id: sessionId }, { projectId: "default" }),
    ).toEqual(initial);
    await expect(
      read.call("get", { id: sessionId }, { projectId: "independent" }),
    ).rejects.toThrow("scope mismatch");
    expect(
      await read.call(
        "workspace",
        { projectId: "default", sessionId },
        { projectId: "default" },
      ),
    ).toEqual({
      projectId: "default",
      sessionId,
      source: "project",
      path: "/workspace",
    });
    const stream = read.subscribe("changed", {
      projectId: "default",
      sessionId,
    });
    expect(observers).toBe(2);
    const next = stream.next();
    await write.call(
      "update",
      { id: sessionId, patch: { title: "After" } },
      { projectId: "default" },
    );
    const event = (await next).value as ConversationCatalogEvent;
    expect(event).toEqual({ sessionId, projectId: "default", deleted: false });
    expect(stored.get(sessionId)?.title).toBe("After");
    expect(notifications).toContainEqual({
      alias: "conversations",
      value: event,
    });
    const notificationCount = notifications.length;
    save.mockRejectedValueOnce(new Error("disk full"));
    await expect(
      write.call(
        "update",
        { id: sessionId, patch: { title: "Unsaved" } },
        { projectId: "default" },
      ),
    ).rejects.toThrow("disk full");
    expect(stored.get(sessionId)?.title).toBe("After");
    expect(notifications).toHaveLength(notificationCount);
    const create = runtime.serviceHandle(
      APP_SHELL_OWNER,
      "conversationOperations",
      "independent",
    );
    const created = (await create.call(
      "create",
      { projectId: "independent" },
      { projectId: "independent" },
    )) as Conversation;
    expect(ensure).toHaveBeenCalledWith(expect.stringContaining(created.id));
    const pending = stream.next().then(
      () => "resolved",
      () => "revoked",
    );
    const draft = (await write.call(
      "create",
      { projectId: removableId },
      { projectId: removableId },
    )) as Conversation;
    expect(await conversations.get(draft.id)).not.toBeNull();
    const editProjects = runtime.serviceHandle(
      APP_SHELL_OWNER,
      "projectOperations",
      removableId,
    );
    saveProject.mockRejectedValueOnce(new Error("catalog full"));
    await expect(
      editProjects.call(
        "remove",
        { id: removableId },
        { projectId: removableId },
      ),
    ).rejects.toThrow("catalog full");
    expect(await conversations.get(draft.id)).not.toBeNull();
    await editProjects.call(
      "remove",
      { id: removableId },
      { projectId: removableId },
    );
    await vi.waitFor(async () =>
      expect(await conversations.get(draft.id)).toBeNull(),
    );
    expect(stored.get(sessionId)?.title).toBe("After");
    await runtime.reconcile(
      new Set([...wanted].filter((id) => id !== projectProvider.manifest.id)),
    );
    expect(await pending).toBe("revoked");
    expect(observers).toBe(0);
    await expect(read.call("get", { id: sessionId })).rejects.toThrow();
  } finally {
    await runtime.close();
    await assistants.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

it("retains a project removal delivered while the initial catalog snapshot is in flight", async () => {
  const projects = new ProjectService(
    { load: async (initial) => initial, save: async () => {} },
    "/workspace",
    {
      ensure: async (path) => path,
      resolve: async (path) => path,
      create: async (parent, name) => `${parent}/${name}`,
      basename: (path) => path.split("/").at(-1)!,
      samePath: (a, b) => a === b,
    },
  );
  await projects.initialize();
  await projects.importDirectory("/race");
  const removedId = projects.snapshot().activeId;
  const conversations = new ConversationService({
    list: async () => [],
    get: async () => null,
    save: async () => {},
  });
  const draft = await conversations.create(removedId);
  const source = projectsSource(projects, {
    listOpeners: () => [],
    openProjectWith: async () => true,
    revealPath: async () => "",
    remove: (id) => projects.remove(id),
  });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached!: () => void;
  const snapshotStarted = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const originalLoad = source.load.bind(source);
  const provider = {
    ...source,
    async load() {
      const module = await originalLoad();
      return {
        async activate(context: PluginContext) {
          const contributions = (await module.activate(context))!;
          const service = contributions.services!["pal.app-projects.catalog"]!;
          const snapshot = service.methods.snapshot!;
          return {
            ...contributions,
            services: {
              ...contributions.services,
              "pal.app-projects.catalog": {
                ...service,
                methods: {
                  ...service.methods,
                  snapshot: {
                    ...snapshot,
                    async call(
                      input: unknown,
                      scope: Parameters<typeof snapshot.call>[1],
                    ) {
                      const value = await snapshot.call(input, scope);
                      reached();
                      await blocked;
                      return value;
                    },
                  },
                },
              },
            },
          };
        },
      };
    },
  };
  const combined = conversationProviderSource({
    conversations,
    attachments: {
      clone: async () => {
        throw new Error("unused");
      },
      remove: async () => {},
    },
    historyIndex: { search: async () => null },
    runs: () => ({
      deleteSession: async () => {},
      deleteMessageTurn: async () => {
        throw new Error("unused");
      },
    }),
  });
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  runtime.add(provider);
  runtime.add(combined.source);
  try {
    const activating = runtime.reconcile(
      new Set([source.manifest.id, combined.source.manifest.id]),
    );
    await snapshotStarted;
    await projects.remove(removedId);
    release();
    await activating;
    expect(
      runtime.available(combined.source.manifest.id),
      JSON.stringify(runtime.list()),
    ).toBe(true);
    await vi.waitFor(async () =>
      expect(await conversations.get(draft.id)).toBeNull(),
    );
  } finally {
    release();
    await runtime.close();
  }
});
