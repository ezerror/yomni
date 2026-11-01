import { workspaceShellSource } from "../src/main/plugins/embedded/workspace-modes";
import {
  executorSource,
  EXECUTOR_OWNER,
} from "../src/main/plugins/embedded/executors";
import { expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";
import { AgentPluginRuntime, ToolRegistry } from "@anypal/agent-host";
import { mkdtemp, mkdir, stat, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  CONVERSATION_CATALOG_CONTRACT,
  CONVERSATION_OPERATIONS_CONTRACT,
  type Conversation,
  type ConversationCatalogEvent,
  type PluginContext,
  type SessionId,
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
import { isolatedProjectOwner } from "./fixtures/project-owner";
import {
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
} from "@anypal/contracts";
import { ConversationService } from "../src/main/services/conversation-service";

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
  const initialProjects = await isolatedProjectOwner(directory);
  const projects = initialProjects.projects;
  const projectProvider = initialProjects.source;
  const expectedWorkspace = projects.get("default").path;
  const removableDirectory = join(directory, "removable");
  await mkdir(removableDirectory);
  await projects.importDirectory(removableDirectory);
  const removableId = projects.snapshot().activeId;
  await initialProjects.runtime.close();
  await projects.close();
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
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async (id) => join(directory, id),
  );
  runtime.add(
    executorSource(() => ({ list: async () => ({ items: [] }) }) as never),
  );
  runtime.add(workspaceShellSource);
  for (const source of initialProjects.sources) runtime.add(source);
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
    ...initialProjects.sources.map((source) => source.manifest.id),
    CONVERSATION_OWNER,
    APP_SHELL_OWNER,
    workspaceShellSource.manifest.id,
    "example.observer",
  ]);
  try {
    await runtime.reconcile(wanted);
    expect(
      runtime.list().every((entry) => entry.state === "active"),
      JSON.stringify(runtime.list()),
    ).toBe(true);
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
      path: expectedWorkspace,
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
    const projectCatalog = runtime.services.hostHandle(
      { provider: "pal.app-projects", service: "pal.app-projects.catalog" },
      PROJECT_CATALOG_CONTRACT,
    );
    await expect(
      projectCatalog.call("get", { id: "independent" }),
    ).rejects.toThrow();
    expect(created.workspaceBinding?.resourceId).toBeTruthy();
    const independentPath = created.workspaceBinding!.path;
    expect((await stat(independentPath)).isDirectory()).toBe(true);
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
    vi.spyOn(
      runtime.services.resolve("pal.app-projects.operations")!.methods.remove!,
      "call",
    ).mockRejectedValueOnce(new Error("catalog full"));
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
    await rm(directory, { recursive: true, force: true });
  }
});

it("retains a project removal delivered while the initial catalog snapshot is in flight", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pal-project-race-"));
  const initialProjects = await isolatedProjectOwner(directory);
  const raceDirectory = join(directory, "race");
  await mkdir(raceDirectory);
  await initialProjects.projects.importDirectory(raceDirectory);
  const removedId = initialProjects.projects.snapshot().activeId;
  const source = initialProjects.source;
  await initialProjects.runtime.close();
  await initialProjects.projects.close();
  const conversations = new ConversationService({
    list: async () => [],
    get: async () => null,
    save: async () => {},
  });
  const draft = await conversations.create(removedId);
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
    async (id) => join(directory, id),
  );
  runtime.add(provider);
  for (const source of initialProjects.sources)
    if (source.manifest.id !== provider.manifest.id) runtime.add(source);
  runtime.add(combined.source);
  try {
    const activating = runtime.reconcile(
      new Set([
        ...initialProjects.sources.map((entry) => entry.manifest.id),
        combined.source.manifest.id,
      ]),
    );
    await snapshotStarted;
    await runtime.services
      .hostHandle(
        {
          provider: "pal.app-projects",
          service: "pal.app-projects.operations",
        },
        PROJECT_OPERATIONS_CONTRACT,
      )
      .call("remove", { id: removedId });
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
    await rm(directory, { recursive: true, force: true });
  }
});
