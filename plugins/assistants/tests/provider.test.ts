import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  Conversation,
  PluginCommandExecution,
  PluginContext,
  PluginContributions,
  SessionId,
  ToolContext,
} from "@anypal/contracts";
import manifest from "../pal-manifest.json";
import packageJson from "../package.json";
import { AgentPluginRuntime, ToolRegistry } from "@anypal/agent-host";
import {
  parsePluginPackage,
  parsePluginManifest,
  type PluginSource,
} from "@anypal/plugin-host";

const memoryState = vi.hoisted(() => ({
  instances: [] as Record<string, any>[],
}));
vi.mock("../src/assistant-memory-service", () => ({
  AssistantMemoryService: class {
    register = vi.fn(async () => {});
    setEnabled = vi.fn();
    onChanged = vi.fn(() => () => {});
    capture = vi.fn(async () => {});
    context = vi.fn(async () => "Saved context");
    search = vi.fn(async () => [{ id: "fact", text: "Saved fact" }]);
    upsert = vi.fn(async (_id, input) => ({ id: "memory", ...input }));
    list = vi.fn(async () => []);
    delete = vi.fn(async () => true);
    request = vi.fn(async () => ({ ok: true }));
    remove = vi.fn(async () => {});
    forgetSession = vi.fn(async () => {});
    dispose = vi.fn(async () => {});
    constructor() {
      memoryState.instances.push(this);
    }
  },
}));
import { activate, deactivate } from "../src/index";

const roots: string[] = [];
afterEach(async () => {
  await deactivate();
  memoryState.instances.splice(0);
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "pal-assistant-activation-"));
  roots.push(directory);
  const controller = new AbortController();
  const signal = controller.signal;
  const rows = new Map<SessionId, Conversation>();
  const projectCalls = vi.fn(async (method: string) =>
    method === "list"
      ? { activeId: "independent", items: [{ id: "independent" }] }
      : { id: "independent" },
  );
  const conversationCalls = vi.fn(async (method: string, input: any) =>
    method === "list" ? [...rows.values()] : (rows.get(input.id) ?? null),
  );
  const operations = vi.fn(async (method: string, input: any) => {
    if (method === "remove") {
      rows.delete(input.id);
      return;
    }
    const row = { ...rows.get(input.id)!, ...input.patch };
    rows.set(row.id, row);
    return row;
  });
  const workspaces = vi.fn(async (method: string, input: any) => {
    if (method === "createConversation") {
      const now = "2026-10-30T00:00:00Z";
      const id = randomUUID() as SessionId;
      rows.set(id, {
        id,
        projectId: input.projectId,
        workspaceBinding: input.resource,
        title: "New chat",
        messages: [],
        createdAt: now,
        updatedAt: now,
      });
      return { sessionId: id };
    }
    const row = {
      ...rows.get(input.sessionId)!,
      workspaceBinding: input.resource,
    };
    rows.set(row.id, row);
    return row;
  });
  const executors = vi.fn(async (method: string) =>
    method === "list"
      ? { items: [], managers: [], unavailable: [] }
      : {
          owner: "example.agents",
          definition: {
            id: "reader",
            name: "Reader",
            revision: "1",
            kind: "agent",
            role: {
              id: "reader",
              name: "Reader",
              prompt: "Read the supplied material",
              tools: ["read"],
            },
          },
        },
  );
  const delegation = {
    roles: vi.fn(async () => [] as any[]),
    options: vi.fn(async () => ({ tools: [], models: [] })),
    spawn: vi.fn(async () => ({ id: "child" })),
    list: vi.fn(async () => []),
    wait: vi.fn(async () => []),
    stop: vi.fn(async () => {}),
  };
  const host = {
    pluginId: "pal.app-assistants",
    userDataPath: directory,
    resourcePath: join(directory, "package"),
    signal,
    invalidateUi: vi.fn(),
    services: {
      projects: { call: projectCalls },
      conversations: { call: conversationCalls },
      conversationOperations: { call: operations },
      workspaceBindings: { call: workspaces },
      executors: { call: executors },
    },
    delegation,
  } as unknown as PluginContext;
  const contributions = (await activate(host))!;
  const context: ToolContext = {
    projectId: "independent",
    sessionId: "",
    runId: "",
    signal,
  };
  const execution = (
    scoped: Partial<ToolContext> = {},
  ): PluginCommandExecution =>
    ({
      context: { ...context, ...scoped },
      request: {
        id: "workspace",
        sessionId: scoped.sessionId ?? "",
        projectId: scoped.projectId ?? "independent",
        locale: "en",
      },
      command: {
        id: "pal.app-assistants.ui",
        requiredPermissions: [],
        readOnly: false,
      },
      grantedPermissions: new Set(manifest.permissions),
    }) as PluginCommandExecution;
  const command = (id: string) =>
    contributions.commands!.find((command) => command.id === id)!;
  const ui = (
    operation: string,
    input?: unknown,
    scope?: Partial<ToolContext>,
  ) =>
    command("pal.app-assistants.ui").run(
      { operation, input },
      execution(scope),
    );
  const methods = contributions.services!["pal.app-assistants.domain"]!.methods;
  return {
    directory,
    controller,
    signal,
    rows,
    host,
    contributions,
    execution,
    command,
    ui,
    methods,
    context,
    memory: memoryState.instances.at(-1)!,
    executors,
    delegation,
    operations,
    workspaces,
  };
}

it("resolves its own conversation provenance and leaves ordinary sessions unclaimed", async () => {
  const f = await fixture();
  const [assistant] = (await f.ui("list")) as { id: string }[];
  const owned = (await f.ui("open", { id: assistant!.id })) as Conversation;
  const resolver = f.command("pal.app-assistants.conversation.resolve");
  expect(resolver.readOnly).toBe(true);
  const resolve = (projectId: string, sessionId: string) =>
    resolver.run({ projectId, sessionId }, f.execution());
  f.operations.mockClear();
  f.workspaces.mockClear();
  expect(await resolve(owned.projectId, owned.id)).toEqual({
    contextKey: assistant!.id,
  });
  const ordinary = {
    id: randomUUID() as SessionId,
    projectId: "independent",
    title: "Ordinary conversation",
    createdAt: "2026-10-30T00:00:00Z",
    updatedAt: "2026-10-30T00:00:00Z",
    messages: [],
  };
  f.rows.set(ordinary.id, ordinary);
  expect(await resolve(ordinary.projectId, ordinary.id)).toBeNull();
  await expect(resolve("different-project", owned.id)).rejects.toThrow(
    "unavailable",
  );
  await expect(resolve("independent", randomUUID())).rejects.toThrow(
    "unavailable",
  );
  f.rows.set(ordinary.id, { ...ordinary, deletedAt: "2026-10-30T01:00:00Z" });
  await expect(resolve(ordinary.projectId, ordinary.id)).rejects.toThrow(
    "unavailable",
  );
  expect(f.operations).not.toHaveBeenCalled();
  expect(f.workspaces).not.toHaveBeenCalled();
});

it("activates through its declared module and saves multiple ordinary chats from the declared UI command", async () => {
  const f = await fixture();
  expect(f.contributions.permissions).toEqual(
    manifest.declarations.provides.permissions,
  );
  expect(f.contributions.slotContributions).toEqual(
    manifest.declarations.consumes.slots,
  );
  expect(
    f.contributions.commands!.map(({ run: _run, ...definition }) => definition),
  ).toEqual(manifest.declarations.provides.commands);
  expect(f.contributions.tools!.map((tool) => tool.definition)).toEqual(
    manifest.tools,
  );
  expect(f.contributions.promptSections!.map((section) => section.id)).toEqual(
    manifest.promptSections.map((section) => section.id),
  );
  const declaredMethods = manifest.declarations.provides.access
    .filter((item) => item.target.kind === "service-method")
    .map((item) => item.target.operation)
    .sort();
  expect(Object.keys(f.methods).sort()).toEqual(declaredMethods);
  expect(
    manifest.declarations.provides.access.every(
      (item) => item.scope === "global",
    ),
  ).toBe(true);
  expect(Object.keys(f.methods)).not.toEqual(
    expect.arrayContaining(["tasks", "startTask", "cancelTask"]),
  );
  expect(
    f.contributions.tools!.map((tool) => tool.definition.id).sort(),
  ).toEqual(["assistant_agents", "assistant_memory"]);
  const identities = (await f.ui("list")) as { id: string }[];
  const created = (await f.ui("create", {
    name: "Second",
    prompt: "Help with research",
  })) as { id: string };
  expect(await f.ui("list")).toHaveLength(2);
  const first = (await f.ui("open", { id: created.id })) as Conversation;
  const next = (await f.ui("open", {
    id: created.id,
    fresh: true,
  })) as Conversation;
  expect(first.id).not.toBe(next.id);
  expect(f.rows.get(first.id)).toMatchObject({
    hidden: true,
    projectId: "independent",
  });
  expect(f.rows.get(first.id)).not.toHaveProperty("assistant");
  const saved = JSON.parse(
    await readFile(
      join(f.directory, "data", "assistants", "assistants.json"),
      "utf8",
    ),
  );
  expect(saved.sessions[first.id]).toEqual({ id: created.id, kind: "chat" });
  expect(f.workspaces).toHaveBeenCalledWith(
    "createConversation",
    expect.objectContaining({ projectId: "independent" }),
    expect.objectContaining({ projectId: "independent" }),
  );
  const scoped = {
    caller: "ordinary.consumer",
    projectId: "independent",
    sessionId: first.id,
    signal: f.signal,
    depth: 1,
  };
  expect(await f.methods.list!.call({}, scoped)).toMatchObject([
    { id: created.id },
  ]);
  await expect(
    f.methods.get!.call({ id: identities[0]!.id }, scoped),
  ).rejects.toThrow("scope mismatch");
  expect(
    await f.methods.list!.call({}, {
      ...scoped,
      sessionId: undefined,
    } as never),
  ).toHaveLength(2);
  f.controller.abort();
  await expect(f.ui("list")).rejects.toThrow();
});

it("resolves configured foreign child agents through the public executor service and runs only bound tools", async () => {
  const f = await fixture();
  const [identity] = (await f.ui("list")) as { id: string }[];
  await f.ui("update", {
    id: identity!.id,
    childAgents: [{ source: "example.agents.source", id: "reader" }],
  });
  const chat = (await f.ui("open", { id: identity!.id })) as Conversation;
  const context = {
    ...f.context,
    sessionId: chat.id,
    runId: "run",
    workspacePath: chat.workspaceBinding!.path,
    userMessage: { id: "user", content: "Remember I prefer tea" },
  };
  const definition = (await f
    .command("pal.app-assistants.executor.resolve")
    .run({ id: identity!.id }, f.execution(context))) as any;
  expect(definition).toMatchObject({
    policyMode: "latest",
    modelPolicy: "conversation",
    members: [
      { name: "Reader", prompt: "Read the supplied material", tools: ["read"] },
    ],
  });
  expect(f.executors).toHaveBeenCalledWith(
    "resolve",
    {
      reference: { source: "example.agents.source", id: "reader" },
      projectId: "independent",
    },
    expect.objectContaining({
      projectId: "independent",
      sessionId: chat.id,
      signal: f.signal,
    }),
  );
  const memory = f.contributions.tools!.find(
    (tool) => tool.definition.id === "assistant_memory",
  )!;
  const agents = f.contributions.tools!.find(
    (tool) => tool.definition.id === "assistant_agents",
  )!;
  expect(memory.isAvailable!(context)).toBe(true);
  expect(agents.isAvailable!(context)).toBe(true);
  expect(memory.isAvailable!({ ...f.context, sessionId: "ordinary" })).toBe(
    false,
  );
  f.rows.set(chat.id, {
    ...f.rows.get(chat.id)!,
    messages: [
      {
        id: "user",
        role: "user",
        content: "Remember I prefer tea",
        createdAt: "2026-10-30T00:00:00Z",
      },
    ],
  });
  await memory.execute(
    { action: "save", text: "Prefers tea", kind: "preference" },
    context,
  );
  expect(f.memory.upsert).toHaveBeenCalledWith(
    identity!.id,
    expect.objectContaining({
      text: "Prefers tea",
      source: {
        kind: "user",
        sessionId: chat.id,
        runId: "run",
        messageId: "user",
      },
    }),
    expect.any(AbortSignal),
  );
  await expect(
    memory.execute(
      { action: "save", text: "Forgery", assistantId: "foreign" },
      context,
    ),
  ).rejects.toThrow();
  await expect(
    memory.execute({ action: "search" }, { ...context, projectId: "foreign" }),
  ).rejects.toThrow("assistant conversation");
  f.delegation.roles.mockResolvedValue(definition.members);
  await agents.execute({ action: "roles" }, context);
  await agents.execute(
    {
      action: "spawn",
      roleId: definition.members[0].id,
      task: "Summarize this file",
    },
    context,
  );
  expect(f.delegation.spawn).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: chat.id }),
    expect.objectContaining({
      id: definition.members[0].id,
      mode: "background",
    }),
    "Summarize this file",
  );
  const snippet = await f.contributions.contextProviders![0]!.provide({
    ...context,
    query: "tea",
    maxChars: 100,
  });
  expect(snippet).toEqual([{ id: "assistant-memory", text: "Saved context" }]);
  const memorySignal = f.memory.upsert.mock.calls[0][2] as AbortSignal;
  expect(memorySignal.aborted).toBe(false);
  f.controller.abort(new Error("Run stopped"));
  expect(memorySignal.aborted).toBe(true);
});

it("captures ordinary completed turns and ignores failed, unowned and delegated runs", async () => {
  const f = await fixture();
  const [identity] = (await f.ui("list")) as { id: string }[];
  const chat = (await f.ui("open", { id: identity!.id })) as Conversation;
  const createdAt = "2026-10-30T00:00:00Z",
    completedAt = "2026-10-30T00:01:00Z";
  f.rows.set(chat.id, {
    ...f.rows.get(chat.id)!,
    messages: [{ id: "user", role: "user", content: "Use tea", createdAt }],
  });
  const event = {
    projectId: "independent",
    sessionId: chat.id,
    runId: "run",
    completedAt,
    outcome: "completed" as const,
    messages: [
      { id: "user", role: "user", text: "Use tea" },
      { id: "reply", role: "assistant", text: "Saved" },
    ],
  };
  const observation = {
    signal: f.signal,
    generate: vi.fn(async () => "unused"),
  };
  await f.contributions.runCompleted!(event, observation);
  expect(f.memory.capture).toHaveBeenCalledWith(
    identity!.id,
    {
      runId: "message:reply",
      sessionId: chat.id,
      user: "Use tea",
      assistant: "Saved",
      userAt: createdAt,
      assistantAt: completedAt,
    },
    observation.signal,
  );
  await f.contributions.runCompleted!(
    { ...event, outcome: "failed" },
    observation,
  );
  await f.contributions.runCompleted!(
    { ...event, sessionId: randomUUID() },
    observation,
  );
  const childId = randomUUID() as SessionId;
  f.rows.set(childId, {
    ...f.rows.get(chat.id)!,
    id: childId,
    delegationSource: {
      parentSessionId: chat.id,
      parentRunId: "run",
      owner: "unrelated.provider",
      agentId: "reader",
      agentName: "Reader",
      delegationId: "child",
    } as never,
  });
  await f.contributions.runCompleted!(
    { ...event, sessionId: childId },
    observation,
  );
  expect(f.memory.capture).toHaveBeenCalledOnce();
  await f.contributions.sessionDeleted!(
    { sessionId: chat.id, projectId: "independent", forgetDerivedData: true },
    f.signal,
  );
  expect(f.memory.forgetSession).toHaveBeenCalledWith(
    identity!.id,
    chat.id,
    f.signal,
  );
  const saved = JSON.parse(
    await readFile(
      join(f.directory, "data", "assistants", "assistants.json"),
      "utf8",
    ),
  );
  expect(saved.sessions[chat.id]).toBeUndefined();
});

it("admits the packaged module through the ordinary Agent runtime and removes its hooks on disable", async () => {
  const f = await fixture();
  await deactivate();
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => f.directory,
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    [{ context: () => ({ userDataPath: f.directory }) }],
  );
  const services = [
    {
      owner: "pal.app-projects",
      aliases: {
        projects: {
          suffix: "catalog",
          methods: ["list", "get"],
          contract: "pal.projects.catalog",
        },
      },
      permissions: ["read"],
    },
    {
      owner: "pal.app-conversations",
      aliases: {
        conversations: {
          suffix: "catalog",
          methods: ["list", "get"],
          contract: "pal.conversations.catalog",
        },
        conversationOperations: {
          suffix: "operations",
          methods: ["update", "remove"],
          contract: "pal.conversations.operations",
        },
      },
      permissions: ["read", "write"],
    },
    {
      owner: "pal.app-workspaces",
      aliases: {
        workspaceBindings: {
          suffix: "bindings",
          methods: ["createConversation", "bind"],
          contract: "pal.conversations.workspaces",
        },
      },
      permissions: ["read", "write"],
    },
    {
      owner: "pal.app-executors",
      aliases: {
        executors: {
          suffix: "catalog",
          methods: ["list", "resolve"],
          contract: "pal.conversations.executors",
        },
      },
      permissions: ["read"],
    },
  ];
  for (const provider of services) {
    const permissions = provider.permissions.map((operation) => ({
      id: `${provider.owner}.${operation}`,
      title: operation,
      description: operation,
      scope: "project" as const,
    }));
    const provides = Object.fromEntries(
      Object.values(provider.aliases).map((entry) => [
        `${provider.owner}.${entry.suffix}`,
        { contract: entry.contract, apiVersion: 1 },
      ]),
    );
    const implementations = Object.fromEntries(
      Object.entries(provider.aliases).map(([alias, entry]) => [
        `${provider.owner}.${entry!.suffix}`,
        {
          contract: entry!.contract,
          apiVersion: 1,
          methods: Object.fromEntries(
            entry!.methods.map((method) => [
              method,
              {
                requiredPermissions: [
                  `${provider.owner}.${alias === "conversationOperations" || alias === "workspaceBindings" ? "write" : "read"}`,
                ],
                call: (input: unknown, scope: any) =>
                  f.host.services![alias]!.call(method, input, scope),
              },
            ]),
          ),
        },
      ]),
    );
    runtime.add({
      manifest: parsePluginManifest({
        id: provider.owner,
        apiVersion: 1,
        name: provider.owner,
        version: "1.0.0",
        main: "embedded",
        activationScope: "global",
        permissions: permissions.map((item) => item.id),
        contributions: ["permissions", "services"],
        declarations: {
          provides: {
            permissions,
            access: Object.values(provider.aliases).flatMap((entry) =>
              entry!.methods.map((operation) => ({
                id: `${provider.owner}.${entry!.suffix}.${operation.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
                title: operation,
                description: operation,
                effect: "read",
                scope: "project",
                target: {
                  kind: "service-method",
                  contract: entry!.contract,
                  operation,
                },
              })),
            ),
          },
        },
        provides,
      }),
      load: async () => ({
        activate: async () => ({ permissions, services: implementations }),
      }),
    } as PluginSource);
  }
  // The providers of these slots are independent of the assistant's packaged source.
  for (const [owner, kind, slot, mode] of [
    [
      "pal.app-executors",
      "pal.app-executors.source",
      "pal.app-executors.sources",
      "data",
    ],
    [
      "pal.app-shell",
      "pal.app-shell.workspace-mode",
      "pal.app-shell.workspace-modes",
      "ui",
    ],
  ] as const) {
    if (owner === "pal.app-executors") continue; // Unresolved data slots may be provided after an executor consumer is loaded.
    const kinds = [
      {
        id: kind,
        version: 1,
        mode,
        contextSchema: { type: "object" },
        contentSchema: { type: "object" },
      },
    ];
    const slots = [{ id: slot, version: 1, kind: { id: kind, version: 1 } }];
    runtime.add({
      manifest: parsePluginManifest({
        id: owner,
        name: owner,
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        contributions: ["kinds", "slots"],
        declarations: { provides: { kinds, slots } },
      }),
      load: async () => ({ activate: async () => ({ kinds, slots }) }),
    });
  }
  const parsed = parsePluginPackage(packageJson, manifest).manifest;
  runtime.add({
    manifest: parsed,
    resourcePath: join(f.directory, "package"),
    load: async () => ({ activate, deactivate }),
  });
  const wanted = new Set([
    ...services.map((source) => source.owner),
    "pal.app-shell",
    parsed.id,
  ]);
  try {
    await runtime.reconcile(wanted);
    expect(
      runtime
        .list()
        .filter((entry) => entry.state === "error")
        .map((entry) => entry.error),
    ).toEqual([]);
    expect(
      runtime.list().find((entry) => entry.manifest.id === parsed.id)?.state,
    ).toBe("active");
    const observed = memoryState.instances.at(-1)!;
    const identity = JSON.parse(
      await readFile(
        join(f.directory, "data", "assistants", "assistants.json"),
        "utf8",
      ),
    ).assistants[0];
    const sessionId = randomUUID() as SessionId;
    const now = "2026-10-30T00:00:00Z";
    f.rows.set(sessionId, {
      id: sessionId,
      projectId: "independent",
      hidden: true,
      title: "Owned chat",
      createdAt: now,
      updatedAt: now,
      messages: [{ id: "user", role: "user", content: "Tea", createdAt: now }],
      workspaceBinding: {
        resourceId: `assistant:${identity.id}`,
        path: identity.workspacePath,
      },
    });
    const event = {
      projectId: "independent",
      sessionId,
      runId: "run",
      outcome: "completed" as const,
      messages: [
        { id: "user", role: "user", text: "Tea" },
        { id: "reply", role: "assistant", text: "Saved" },
      ],
    };
    expect(await runtime.observeRun(event, async () => "unused")).toBe("done");
    expect(observed.capture).toHaveBeenCalledOnce();
    await runtime.reconcile(
      new Set([...wanted].filter((id) => id !== parsed.id)),
    );
    expect(
      runtime.list().find((entry) => entry.manifest.id === parsed.id)?.state,
    ).toBe("inactive");
    expect(observed.dispose).toHaveBeenCalledOnce();
    await runtime.observeRun(event, async () => "unused");
    expect(observed.capture).toHaveBeenCalledOnce();
  } finally {
    await runtime.close();
  }
});
