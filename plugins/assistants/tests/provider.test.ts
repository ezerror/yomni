import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import type {
  PluginCommandExecution,
  PluginContext,
  SessionId,
  ToolContext,
} from "@yomni/contracts";
import type { Conversation } from "../shared/types";
import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { localTasks } from "../../../tools/test-fixtures/local-tasks";
import manifest from "../yomni-manifest.json";
import packageJson from "../package.json";
import {
  PluginRuntime,
  parsePluginPackage,
  parsePluginManifest,
} from "@yomni/plugin-host";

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
const providers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await deactivate();
  await Promise.all(providers.splice(0).map((provider) => provider.close()));
  memoryState.instances.splice(0);
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture() {
  const directory = await mkdtemp(
    join(tmpdir(), "yomni-assistant-activation-"),
  );
  roots.push(directory);
  const controller = new AbortController();
  const signal = controller.signal;
  const rows = new Map<SessionId, Conversation>();
  const projectCalls = vi.fn(
    async (_method: string, input: { id: string }) => ({ id: input.id }),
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
    spawn: vi.fn(async () => ({ id: "child" })),
    list: vi.fn(async () => []),
    wait: vi.fn(async () => []),
    stop: vi.fn(async () => {}),
  };
  const host = {
    pluginId: "yomni.app-assistants",
    storagePath: directory,
    resourcePath: join(directory, "package"),
    signal,
    invalidateUi: vi.fn(),
    catalog: {
      list: () => [
        { manifest: parsePluginPackage(packageJson, manifest).manifest },
      ],
    },
    services: {
      projects: { call: projectCalls },
      workflowQuery: {
        call: async (method: string, input: { args: any[] }) => {
          if (method === "catalog") return [...rows.values()];
          return rows.get(input.args[0]) ?? null;
        },
      },
      workflowWrite: {
        call: async (method: string, input: { args: any[] }) => {
          const [id, value, binding] = input.args;
          if (method === "create") {
            const now = "2026-10-30T00:00:00Z";
            const sessionId = randomUUID() as SessionId;
            const row = {
              id: sessionId,
              ...(id ? { projectId: id } : {}),
              title: "New chat",
              messages: [],
              createdAt: now,
              updatedAt: now,
              ...value,
            };
            rows.set(sessionId, row);
            return row;
          }
          if (method === "setWorkspaceBinding")
            return workspaces("bind", {
              sessionId: id,
              ...(value ? { projectId: value } : {}),
              resource: binding,
            });
          return operations(
            method === "delete" ? "remove" : method,
            method === "delete" ? { id, ...value } : { id, patch: value },
          );
        },
      },
      workspaceResources: {
        call: async (_method: string, input: { path: string }) => ({
          id: "registered-workspace",
          path: input.path,
        }),
      },
      executors: { call: executors },
      toolsCatalog: {
        call: async () => ({
          disabledOwners: [],
          disabledTools: [],
          tools: [],
        }),
      },
      delegation: {
        call: async (method: keyof typeof delegation, input: { args: any[] }) =>
          (delegation[method] as Function)(...input.args),
      },
    },
    tasks: localTasks(signal),
  } as unknown as PluginContext;
  const provider = await toolProviderFixture(
    activate,
    host,
    parsePluginPackage(packageJson, manifest).manifest,
  );
  providers.push(provider);
  const contributions = provider.contributions;
  const context: ToolContext = {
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
        ...(scoped.projectId ? { projectId: scoped.projectId } : {}),
        locale: "en",
      },
      command: {
        id: "yomni.app-assistants.ui",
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
    command("yomni.app-assistants.ui").run(
      { operation, input },
      execution(scope),
    );
  const methods =
    contributions.services!["yomni.app-assistants.domain"]!.methods;
  return {
    provider,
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
    executor: (id: string, scoped: Partial<ToolContext> = {}) => {
      const authority = {
        pluginId: "test.executor-consumer",
        manifest: {
          id: "test.executor-consumer",
          name: "Executor consumer",
          version: "1",
          apiVersion: 1 as const,
          permissions: ["yomni.executors.read"],
        },
        grantedPermissions: ["yomni.executors.read"],
        signal,
        available: () => !signal.aborted,
      };
      return contributions.services![
        "yomni.app-assistants.source"
      ]!.methods.resolve!.call(
        { id },
        {
          caller: authority.pluginId,
          callerAuthority: authority,
          ownerSignal: signal,
          signal,
          depth: 1,
          ...(scoped.projectId ? { projectId: scoped.projectId } : {}),
          ...(scoped.sessionId ? { sessionId: scoped.sessionId } : {}),
        },
      );
    },
    support: (
      kind: string,
      method: string,
      input: unknown,
      scope: Partial<ToolContext> = {},
    ) => {
      const authority = {
        pluginId: "test.support-consumer",
        manifest: {
          apiVersion: 1 as const,
          id: "test.support-consumer",
          name: "Support consumer",
          version: "1.0.0",
          permissions: [
            "yomni.agent-support.read",
            "yomni.agent-support.manage",
            "yomni.agent-support.observe",
          ],
        },
        grantedPermissions: [
          "yomni.agent-support.read",
          "yomni.agent-support.manage",
          "yomni.agent-support.observe",
        ],
        signal,
        available: () => !signal.aborted,
      };
      return contributions.services![
        "yomni.app-assistants.agent-support." + kind
      ]!.methods[method]!.call(input, {
        caller: authority.pluginId,
        callerAuthority: authority,
        ownerSignal: signal,
        signal,
        depth: 1,
        ...(scope.projectId ? { projectId: scope.projectId } : {}),
        ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
      });
    },
  };
}

it("publishes executor changes for assistant edits while session and memory updates remain quiet", async () => {
  const f = await fixture();
  const changed = vi.fn();
  const caller = "test.executor-consumer";
  const close = f.contributions.services![
    "yomni.app-assistants.source"
  ]!.events!.changed!.subscribe(changed, {
    caller,
    callerAuthority: {
      pluginId: caller,
      manifest: {
        id: caller,
        name: caller,
        version: "1",
        apiVersion: 1,
        permissions: ["yomni.executors.read"],
      },
      grantedPermissions: ["yomni.executors.read"],
      signal: f.signal,
      available: () => !f.signal.aborted,
    },
    signal: f.signal,
    ownerSignal: f.signal,
    depth: 1,
  });
  const created = (await f.ui("create", {
    name: "Writer",
    prompt: "Draft clear prose",
    avatar: "artist",
  })) as { id: string; avatar: string };
  expect(created.avatar).toBe("artist");
  expect(changed).toHaveBeenCalledTimes(1);
  await f.ui("open", { id: created.id });
  expect(changed).toHaveBeenCalledTimes(1);
  const memoryChanged = f.memory.onChanged.mock.calls[0]![0] as () => void;
  memoryChanged();
  expect(changed).toHaveBeenCalledTimes(1);
  const edited = await f.ui("update", {
    id: created.id,
    name: "Editor",
    avatar: "detective",
  });
  expect(edited).toMatchObject({ avatar: "detective" });
  expect(changed).toHaveBeenCalledTimes(2);
  close();
  await f.ui("update", { id: created.id, name: "Writer" });
  expect(changed).toHaveBeenCalledTimes(2);
});

it("resolves its own conversation provenance and leaves ordinary sessions unclaimed", async () => {
  const f = await fixture();
  const [assistant] = (await f.ui("list")) as { id: string }[];
  const owned = (await f.ui("open", { id: assistant!.id })) as Conversation;
  const resolver = f.command("yomni.app-assistants.conversation.resolve");
  expect(resolver.readOnly).toBe(true);
  const resolve = (projectId: string | undefined, sessionId: string) =>
    resolver.run(
      { ...(projectId ? { projectId } : {}), sessionId },
      f.execution(),
    );
  f.operations.mockClear();
  f.workspaces.mockClear();
  expect(await resolve(owned.projectId, owned.id)).toEqual({
    contextKey: assistant!.id,
  });
  const ordinary: Conversation = {
    id: randomUUID() as SessionId,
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
  expect((await f.provider.catalog(f.context)).definitions).toEqual([]);
  const prompts = (await f.support("prompts", "catalog", {})) as {
    declarations: { id: string }[];
  };
  expect(prompts.declarations.map((section) => section.id)).toEqual(
    manifest.promptSections.map((section) => section.id),
  );
  const declaredMethods = manifest.declarations.provides.access
    .filter(
      (item) =>
        item.target.kind === "service-method" &&
        item.target.contract === "yomni.assistants",
    )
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
  const catalog = await f.provider.catalog({
    ...f.context,
    sessionId: first.id,
    workspacePath: first.workspaceBinding!.path,
  });
  expect(catalog.definitions).toEqual(
    manifest.tools.filter((tool) => tool.id === "assistant_memory"),
  );
  expect(f.rows.get(first.id)).toMatchObject({
    hidden: true,
  });
  expect(f.rows.get(first.id)).not.toHaveProperty("assistant");
  const saved = JSON.parse(
    await readFile(join(f.directory, "assistants.json"), "utf8"),
  );
  expect(saved.sessions[first.id]).toEqual({ id: created.id, kind: "chat" });
  expect(f.workspaces).toHaveBeenCalledWith(
    "bind",
    expect.objectContaining({
      sessionId: first.id,
      resource: first.workspaceBinding,
    }),
  );
  const scoped = {
    caller: "ordinary.consumer",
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

it("persists large assistant selections and forwards an explicit wait deadline without a fixed ceiling", async () => {
  const f = await fixture();
  const input = {
    name: "Companion".repeat(20),
    prompt: "instructions ".repeat(3000),
    tools: Array.from({ length: 300 }, (_, i) => `tool-${i}`),
    childAgents: Array.from({ length: 40 }, (_, i) => ({
      source: "example.roles",
      id: `role-${i}`,
    })),
  };
  const created = (await f.ui("create", input)) as { id: string };
  expect(await f.ui("list")).toEqual(
    expect.arrayContaining([expect.objectContaining(input)]),
  );
  const opened = (await f.ui("open", { id: created.id })) as Conversation;
  const scope = {
    ...f.context,
    sessionId: opened.id,
    workspacePath: opened.workspaceBinding!.path,
  };
  expect((await f.provider.catalog(scope)).definitions).toEqual(manifest.tools);
  await expect(
    f.provider.invoke(
      "assistant_agents",
      { action: "wait", ids: [], timeoutMs: 120001 },
      scope,
    ),
  ).resolves.toEqual({ tasks: [] });
  expect(f.delegation.wait).toHaveBeenCalledWith(
    expect.any(Object),
    [],
    120001,
  );
  const saved = JSON.parse(
    await readFile(join(f.directory, "assistants.json"), "utf8"),
  );
  expect(
    saved.assistants.find((item: { id: string }) => item.id === created.id),
  ).toMatchObject(input);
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
  const definition = (await f.executor(identity!.id, context)) as any;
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
    },
    expect.objectContaining({
      sessionId: chat.id,
      signal: f.signal,
    }),
  );
  expect(
    await f.provider.validate(
      "assistant_memory",
      { action: "search" },
      context,
    ),
  ).toMatchObject({ available: true });
  expect(
    await f.provider.validate("assistant_agents", { action: "roles" }, context),
  ).toMatchObject({ available: true });
  expect((await f.provider.catalog(context)).definitions).toContainEqual(
    expect.objectContaining({
      id: "assistant_agents",
      loadingMode: "resident",
    }),
  );
  const guidance = (availableToolIds: string[]) =>
    f.support(
      "prompts",
      "provide",
      {
        id: "yomni.app-assistants.guidance",
        request: { sessionId: chat.id, runId: context.runId, availableToolIds },
      },
      context,
    );
  expect(await guidance(["assistant_agents"])).toContain(
    "first call assistant_agents with action roles",
  );
  expect(await guidance(["assistant_memory"])).not.toContain(
    "assistant_agents",
  );
  expect(
    await f.provider.validate(
      "assistant_memory",
      { action: "search" },
      { ...f.context, sessionId: "ordinary" },
    ),
  ).toMatchObject({ available: false });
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
  await f.provider.invoke(
    "assistant_memory",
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
    f.provider.invoke(
      "assistant_memory",
      { action: "save", text: "Forgery", assistantId: "foreign" },
      context,
    ),
  ).rejects.toThrow();
  await expect(
    f.provider.invoke(
      "assistant_memory",
      { action: "search" },
      { ...context, projectId: "foreign" },
    ),
  ).rejects.toThrow("assistant conversation");
  f.delegation.roles.mockResolvedValue(definition.members);
  await f.provider.invoke("assistant_agents", { action: "roles" }, context);
  await f.provider.invoke(
    "assistant_agents",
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
      mode: "foreground",
    }),
    "Summarize this file",
  );
  const { signal: _signal, ...request } = context;
  const snippet = await f.support(
    "context",
    "collect",
    { ...request, query: "tea", maxChars: 100 },
    context,
  );
  expect(snippet).toEqual([
    {
      id: "assistant-memory",
      owner: "yomni.app-assistants",
      text: "Saved context",
    },
  ]);
  const memorySignal = f.memory.upsert.mock.calls[0][2] as AbortSignal;
  expect(memorySignal).toBeInstanceOf(AbortSignal);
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
    sessionId: chat.id,
    runId: "run",
    completedAt,
    outcome: "completed" as const,
    messages: [
      { id: "user", role: "user", text: "Use tea" },
      { id: "reply", role: "assistant", text: "Saved" },
    ],
  };
  const deliver = (event: Record<string, unknown>) =>
    f.support(
      "observations",
      "deliver",
      { event, generation: {} },
      { sessionId: event.sessionId as string },
    );
  await deliver(event);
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
    f.signal,
  );
  await deliver({ ...event, outcome: "failed" });
  await deliver({ ...event, sessionId: randomUUID() });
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
  await deliver({ ...event, sessionId: childId });
  expect(f.memory.capture).toHaveBeenCalledOnce();
  await f.support(
    "cleanups",
    "deliver",
    { sessionId: chat.id, forgetDerivedData: true },
    { sessionId: chat.id },
  );
  expect(f.memory.forgetSession).toHaveBeenCalledWith(
    identity!.id,
    chat.id,
    f.signal,
  );
  const saved = JSON.parse(
    await readFile(join(f.directory, "assistants.json"), "utf8"),
  );
  expect(saved.sessions[chat.id]).toBeUndefined();
});

it("activates its source with public owner services and owns data without a user-data extension", async () => {
  const f = await fixture();
  await deactivate();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(f.directory, owner),
  );
  const wanted = new Set<string>();
  const require = createRequire(import.meta.url);
  for (const name of [
    "conversations",
    "run-state",
    "conversation-workflow",
    "workspaces",
    "executors",
  ]) {
    const directory = fileURLToPath(
      new URL("../../" + name + "/", import.meta.url),
    );
    const pkg = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    );
    const declaration = JSON.parse(
      await readFile(join(directory, "yomni-manifest.json"), "utf8"),
    );
    const manifest = parsePluginPackage(pkg, declaration).manifest;
    const entry = join(directory, manifest.main!);
    runtime.add({
      manifest,
      resourcePath: directory,
      load: async () => {
        delete require.cache[require.resolve(entry)];
        return require(entry);
      },
    });
    wanted.add(manifest.id);
  }
  const parsed = parsePluginPackage(packageJson, manifest).manifest;
  runtime.add({
    manifest: parsed,
    resourcePath: fileURLToPath(new URL("../", import.meta.url)),
    load: async () => ({ activate, deactivate }),
  });
  wanted.add(parsed.id);
  let handle!: import("@yomni/contracts").ServiceHandle;
  runtime.add({
    manifest: parsePluginManifest({
      id: "test.assistant-consumer",
      name: "Assistant consumer",
      apiVersion: 1,
      version: "1.0.0",
      main: "fixture",
      declarations: {},
      permissions: ["yomni.app-assistants.read", "yomni.app-assistants.write"],
      consumes: {
        assistants: {
          contract: "yomni.assistants",
          apiVersion: 1,
          autoBind: true,
        },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        handle = host.services!.assistants!;
      },
    }),
  });
  wanted.add("test.assistant-consumer");
  try {
    await runtime.reconcile(wanted);
    expect(
      runtime
        .list()
        .filter((entry) => entry.state === "error")
        .map((entry) => ({ id: entry.manifest.id, error: entry.error })),
    ).toEqual([]);
    const [assistant] = (await handle.call("list", {})) as { id: string }[];
    const chat = (await handle.call("open", {
      id: assistant!.id,
    })) as Conversation;
    expect(chat).not.toHaveProperty("projectId");
    expect(chat.workspaceBinding?.resourceId).toMatch(/^[0-9a-f-]{36}$/);
    const saved = JSON.parse(
      await readFile(join(f.directory, parsed.id, "assistants.json"), "utf8"),
    );
    expect(saved.sessions[chat.id]).toEqual({
      id: assistant!.id,
      kind: "chat",
    });
    expect(chat.workspaceBinding?.path.toLowerCase()).toContain(
      join(f.directory, parsed.id, "workspaces").toLowerCase(),
    );
    const observed = memoryState.instances.at(-1)!;
    await runtime.reconcile(
      new Set(
        [...wanted].filter(
          (id) => id !== parsed.id && id !== "test.assistant-consumer",
        ),
      ),
    );
    expect(observed.dispose).toHaveBeenCalledOnce();
    expect(
      runtime
        .list()
        .find((entry) => entry.manifest.id === "yomni.conversation-workflow")
        ?.state,
    ).toBe("active");
  } finally {
    await runtime.close();
  }
});

it("updates assistant chat titles, pinning and archive state through the owned workflow boundary", async () => {
  const f = await fixture();
  const [assistant] = (await f.ui("list")) as { id: string }[];
  const chat = (await f.ui("open", { id: assistant!.id })) as Conversation;
  await f.ui("conversationUpdate", {
    id: chat.id,
    patch: {
      title: "Renamed",
      pinned: true,
      pinScope: "global",
      archived: true,
    },
  });
  expect(f.rows.get(chat.id)).toMatchObject({
    title: "Renamed",
    pinned: true,
    pinScope: "global",
    archived: true,
    hidden: true,
  });
  await f.ui("conversationUpdate", {
    id: chat.id,
    patch: { archived: false, pinned: false },
  });
  expect(f.rows.get(chat.id)).toMatchObject({
    archived: false,
    pinned: false,
    hidden: true,
  });
  await expect(
    f.ui("conversationUpdate", { id: chat.id, patch: { hidden: false } }),
  ).rejects.toThrow();
});
