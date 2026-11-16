import { configurationLifecycleSource } from "../src/main/platform/configuration-lifecycle-source";
import { builtSource } from "../../../tools/test-fixtures/run-owner";

import { expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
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
} from "@yomni/contracts";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
const CONVERSATION_OWNER = "yomni.app-conversations",
  CONVERSATION_READ = "yomni.app-conversations.read";
import {
  appShellSource,
  APP_SHELL_OWNER,
} from "../../../tools/test-fixtures/project-workspace-consumer";
import { isolatedProjectOwner } from "./fixtures/project-owner";
import {
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
} from "@yomni/contracts";
import type { ConversationService } from "../src/main/services/conversation-service";
import {
  conversationOwnerSources,
  connectConversationClient,
} from "./fixtures/conversation-bridge";
import { CONVERSATION_RECORDS_WRITE } from "@yomni/contracts/conversation-records";

it("routes workspace and external conversation observers through declared project and conversation providers", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "yomni-embedded-conversations-"),
  );
  const sessionId = "aee48aaf-974c-4bd4-9b93-56e77809a18b" as SessionId;
  let projectId = "";
  let initial: Conversation = {
    id: sessionId,
    projectId: projectId,
    title: "Before",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    messages: [],
  };
  let conversations!: ConversationService;
  let observers = 0;
  const owners = [
    configurationLifecycleSource({ forget: async () => {} }),
    ...(await conversationOwnerSources({ history: true })),
    await localPluginSource(
      join(import.meta.dirname, "../../../plugins/conversation-workspaces"),
    ),
  ];
  const workflow = owners.find(
    (source) => source.manifest.id === "yomni.conversation-workflow",
  )!;
  const loadWorkflow = workflow.load.bind(workflow);
  workflow.load = async () => {
    const module = await loadWorkflow();
    return {
      ...module,
      async activate(host) {
        const result = (await module.activate(host))!;
        const event =
          result.services!["yomni.conversation-workflow.query"]!.events!.changed!;
        const subscribe = event.subscribe.bind(event);
        return {
          ...result,
          services: {
            ...result.services,
            "yomni.conversation-workflow.query": {
              ...result.services!["yomni.conversation-workflow.query"]!,
              events: {
                ...result.services!["yomni.conversation-workflow.query"]!.events,
                changed: {
                  ...event,
                  subscribe(emit, context) {
                    ++observers;
                    const off = subscribe(emit, context);
                    return () => {
                      --observers;
                      off();
                    };
                  },
                },
              },
            },
          },
        };
      },
    };
  };
  const initialProjects = await isolatedProjectOwner(directory);
  const projects = initialProjects.projects;
  const projectProvider = initialProjects.source;
  const workspace = join(directory, "workspace");
  await mkdir(workspace);
  await projects.importDirectory(workspace);
  projectId = projects.snapshot().activeId;
  initial = { ...initial, projectId };
  const expectedWorkspace = projects.get(projectId).path;
  const removableDirectory = join(directory, "removable");
  await mkdir(removableDirectory);
  await projects.importDirectory(removableDirectory);
  const removableId = projects.snapshot().activeId;
  await projects.close();
  await initialProjects.runtime.close();
  const conversationProvider = await localPluginSource(
    join(import.meta.dirname, "../../../plugins/conversation-views"),
  );
  const notifications: { alias: string; value: unknown }[] = [];
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(directory, id),
  );
  const workspaceShellSource = await builtSource("workbench");
  runtime.add(workspaceShellSource);
  for (const source of initialProjects.sources) runtime.add(source);
  for (const source of owners) runtime.add(source);
  runtime.add(conversationProvider);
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
    ...initialProjects.sources.map((source) => source.manifest.id),
    ...owners.map((source) => source.manifest.id),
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
    conversations = connectConversationClient(runtime);
    await runtime.services
      .hostHandle(
        { provider: "yomni.conversations", service: "yomni.conversations.write" },
        CONVERSATION_RECORDS_WRITE,
      )
      .call("create", {
        id: sessionId,
        projectId: projectId,
        title: "Before",
        initial: {
          messages: [],
          preferences: {},
          pinned: false,
          archived: false,
        },
      });
    initial = (await conversations.get(sessionId))!;
    expect(
      Object.values(conversationProvider.manifest.provides!)
        .map((service) => service.contract)
        .sort(),
    ).toEqual([
      "yomni.conversations.catalog",
      "yomni.conversations.events",
      "yomni.conversations.history",
      "yomni.conversations.operations",
    ]);
    const read = handles!.conversations!;
    const queryList = runtime.services.resolve(
      "yomni.conversation-workflow.query",
    )!.methods.list!;
    const list = queryList.call.bind(queryList);
    vi.spyOn(queryList, "call").mockImplementationOnce(
      async (input, context) => {
        await new Promise((resolve) => setTimeout(resolve, 6000));
        return list(input, context);
      },
    );
    vi.useFakeTimers();
    try {
      const slow = read.call(
        "list",
        { projectId: projectId },
        { projectId: projectId },
      );
      await Promise.all([
        expect(slow).resolves.toEqual([
          {
            id: initial.id,
            projectId: initial.projectId,
            title: initial.title,
            updatedAt: initial.updatedAt,
            pinned: false,
            archived: false,
          },
        ]),
        vi.advanceTimersByTimeAsync(6001),
      ]);
    } finally {
      vi.useRealTimers();
    }

    expect(handles!.edits).toBeUndefined();
    const write = runtime.serviceHandle(
      APP_SHELL_OWNER,
      "conversationOperations",
      projectId,
    );
    expect(
      await read.call("get", { id: sessionId }, { projectId: projectId }),
    ).toEqual(initial);
    await expect(
      read.call("get", { id: sessionId }, { projectId: "independent" }),
    ).rejects.toThrow("scope mismatch");
    expect(
      await read.call(
        "workspace",
        { projectId: projectId, sessionId },
        { projectId: projectId },
      ),
    ).toEqual({
      projectId: projectId,
      sessionId,
      source: "project",
      path: expectedWorkspace,
    });
    const stream = read.subscribe("changed", {
      projectId: projectId,
      sessionId,
    });
    expect(observers).toBe(2);
    const next = stream.next();
    await write.call(
      "update",
      { id: sessionId, patch: { title: "After" } },
      { projectId: projectId },
    );
    const event = (await next).value as ConversationCatalogEvent;
    expect(event).toEqual({ sessionId, projectId: projectId, deleted: false });
    expect((await conversations.get(sessionId))?.title).toBe("After");
    expect(notifications).toContainEqual({
      alias: "conversations",
      value: event,
    });
    const notificationCount = notifications.length;
    vi.spyOn(
      runtime.services.resolve("yomni.conversations.write")!.methods.commit!,
      "call",
    ).mockRejectedValueOnce(new Error("disk full"));
    await expect(
      write.call(
        "update",
        { id: sessionId, patch: { title: "Unsaved" } },
        { projectId: projectId },
      ),
    ).rejects.toThrow("disk full");
    expect((await conversations.get(sessionId))?.title).toBe("After");
    expect(notifications).toHaveLength(notificationCount);
    const create = runtime.serviceHandle(
      APP_SHELL_OWNER,
      "conversationOperations",
    );
    const created = (await create.call("create", {})) as Conversation;
    const projectCatalog = runtime.services.hostHandle(
      { provider: "yomni.app-projects", service: "yomni.app-projects.catalog" },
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
      runtime.services.resolve("yomni.app-projects.operations")!.methods.remove!,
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
    expect((await conversations.get(sessionId))?.title).toBe("After");
    await runtime.reconcile(
      new Set([...wanted].filter((id) => id !== CONVERSATION_OWNER)),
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
  const directory = await mkdtemp(join(tmpdir(), "yomni-project-race-"));
  const initialProjects = await isolatedProjectOwner(directory);
  const raceDirectory = join(directory, "race");
  await mkdir(raceDirectory);
  await initialProjects.projects.importDirectory(raceDirectory);
  const removedId = initialProjects.projects.snapshot().activeId;
  const source = initialProjects.source;
  await initialProjects.projects.close();
  await initialProjects.runtime.close();
  const owners = [
    configurationLifecycleSource({ forget: async () => {} }),
    ...(await conversationOwnerSources({ history: true })),
    await localPluginSource(
      join(import.meta.dirname, "../../../plugins/conversation-workspaces"),
    ),
  ];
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
          const service = contributions.services!["yomni.app-projects.catalog"]!;
          const snapshot = service.methods.snapshot!;
          return {
            ...contributions,
            services: {
              ...contributions.services,
              "yomni.app-projects.catalog": {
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
  const combined = await localPluginSource(
    join(import.meta.dirname, "../../../plugins/conversation-views"),
  );
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(directory, id),
  );
  runtime.add(provider);
  for (const source of initialProjects.sources)
    if (source.manifest.id !== provider.manifest.id) runtime.add(source);
  for (const source of owners) runtime.add(source);
  const base = [...initialProjects.sources, ...owners].map(
    (source) => source.manifest.id,
  );
  await runtime.reconcile(new Set(base));
  const conversations = connectConversationClient(runtime);
  const draft = await conversations.create(removedId);
  runtime.add(combined);
  try {
    const activating = runtime.reconcile(
      new Set([
        ...initialProjects.sources.map((entry) => entry.manifest.id),
        ...owners.map((entry) => entry.manifest.id),
        combined.manifest.id,
      ]),
    );
    await snapshotStarted;
    await runtime.services
      .hostHandle(
        {
          provider: "yomni.app-projects",
          service: "yomni.app-projects.operations",
        },
        PROJECT_OPERATIONS_CONTRACT,
      )
      .call("remove", { id: removedId });
    release();
    await activating;
    expect(
      runtime.available(combined.manifest.id),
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
