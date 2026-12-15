import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type {
  ToolContribution,
  ToolContext,
  PluginCommandContribution,
} from "@yomni/contracts";
import type {
  PluginManifest,
  ServiceHandle,
  PluginContext,
  PluginService,
  PluginModule,
  ToolHookContribution,
} from "@yomni/contracts/plugin";
import { PluginRuntime, parsePluginPackage } from "@yomni/plugin-host";
import {
  createToolProvider,
  createDynamicToolProvider,
  toolProviderRevision,
  createToolHookProviders,
} from "../../../packages/plugin-sdk/src/tool-provider";
import { bindPluginModule } from "../../../packages/plugin-sdk/src/yomni-binding";
import { yomni } from "../../../packages/plugin-sdk/src/yomni";
import { AgentToolsClient } from "../../../packages/plugin-sdk/src/agent-tools";
import { CONVERSATION_WORKFLOW_QUERY } from "@yomni/contracts/conversation-workflow";
import pkg from "../package.json";
import declaration from "../yomni-manifest.json";
import { activate } from "../src/index";
import type { PluginSource } from "@yomni/plugin-host";
import {
  TOOL_GUARDS_CONTRACT,
  TOOL_RESULTS_CONTRACT,
} from "@yomni/contracts/tool-provider";
import type {
  AgentToolsExecutionResult,
  AgentToolsExecutionSnapshot,
} from "@yomni/contracts/agent-tools";

const manager = parsePluginPackage(pkg, declaration).manifest;
const providerId = "example.tools";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const definition = (id = "read", requiredPermissions = ["yomni.fs.read"]) => ({
  id,
  title: `Title ${id}`,
  description: `Description ${id}`,
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
  requiredPermissions,
});
const bare = (id: string): PluginManifest => ({
  apiVersion: 1,
  id,
  name: id,
  main: "test.js",
  version: "1.0.0",
  declarations: {},
  permissions: [],
});
async function fixture(
  tools: readonly ToolContribution[] = [
    { definition: definition(), execute: async (input) => input },
  ],
  options: {
    commands?: readonly PluginCommandContribution[];
    dynamic?: (
      context?: import("@yomni/contracts/tool-provider").ToolProviderContext,
    ) => readonly ToolContribution[];
    builtOwner?: boolean;
    builtProvider?: PluginModule;
    providerManifest?: PluginManifest;
    hookSources?: readonly PluginSource[];
    catalogReads?: (pluginId?: string) => void;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "yomni-agent-tools-"));
  const enabled = new Set([
    manager.id,
    providerId,
    "test.consumer",
    "test.readonly",
    "test.other",
  ]);
  const loaded = vi.fn();
  const hosts = new Map<string, PluginContext>();
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  cleanups.push(async () => {
    await runtime.close();
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unsafe cleanup");
    await rm(root, { recursive: true, force: true });
  });
  runtime.add({
    manifest: manager,
    load: async () => {
      if (!options.builtOwner)
        return {
          activate: async (host: PluginContext) => {
            if (!options.catalogReads) return activate(host);
            const observed = Object.create(host) as PluginContext;
            Object.defineProperty(observed, "catalog", {
              value: {
                get revision() {
                  return host.catalog!.revision;
                },
                list(pluginId?: string) {
                  options.catalogReads!(pluginId);
                  return host.catalog!.list(pluginId);
                },
                changes: (signal?: AbortSignal) =>
                  host.catalog!.changes(signal),
              },
            });
            return activate(observed);
          },
        };
      const require = createRequire(import.meta.url);
      delete require.cache[require.resolve("../dist/index.cjs")];
      return require("../dist/index.cjs");
    },
  });
  for (const hook of options.hookSources ?? []) {
    enabled.add(hook.manifest.id);
    runtime.add(hook);
  }
  runtime.add({
    manifest: options.providerManifest ?? {
      ...bare(providerId),
      permissions: [
        ...new Set(
          [...tools, ...(options.dynamic?.() ?? [])].flatMap(
            (tool) => tool.definition.requiredPermissions,
          ),
        ),
      ],
      ...(options.dynamic
        ? {}
        : { tools: tools.map((tool) => tool.definition) }),
      consumes: {
        toolAuthorizations: {
          contract: "yomni.tools.authorizations",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
          optional: true,
          bindingMode: "dynamic",
        },
      },
      declarations: {
        consumes: {
          commands: (options.commands ?? []).map((command) => ({
            id: command.id,
            reason: "Execute this declared operation from its tool",
          })),
        },
      },
      provides: {
        "example.tools.provider": {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
        },
      },
    },
    load: async () => {
      loaded();
      if (options.builtProvider) return options.builtProvider;
      return bindPluginModule({
        activate: async (host) => {
          hosts.set(providerId, host);
          if (!options.dynamic)
            return {
              services: {
                "example.tools.provider": createToolProvider(host, tools),
              },
            };
          return {
            services: {
              "example.tools.provider": createDynamicToolProvider(host, {
                scopeKey: (context) =>
                  JSON.stringify([
                    context?.projectId,
                    context?.sessionId,
                    context?.workspacePath,
                  ]),
                snapshot: (context) => {
                  const tools = options.dynamic!(context);
                  return {
                    revision: toolProviderRevision(
                      tools.map((tool) => tool.definition),
                    ),
                    tools,
                  };
                },
              }),
            },
          };
        },
      });
    },
  });
  const handles = new Map<string, Readonly<Record<string, ServiceHandle>>>();
  for (const [id, permissions] of [
    [
      "test.consumer",
      [
        "yomni.agent-tools.read",
        "yomni.agent-tools.execute",
        "yomni.agent-tools.manage",
      ],
    ],
    ["test.other", ["yomni.agent-tools.execute"]],
    ["test.readonly", ["yomni.agent-tools.read"]],
  ] as const) {
    const consumes = {
      catalog: {
        contract: "yomni.agent-tools.catalog",
        apiVersion: 1,
        autoBind: true,
      },
      ...(permissions.includes("yomni.agent-tools.execute" as never)
        ? {
            execution: {
              contract: "yomni.agent-tools.execution",
              apiVersion: 1,
              transport: "reference" as const,
              autoBind: true,
            },
            approvals: {
              contract: "yomni.agent-tools.approvals",
              apiVersion: 1,
              autoBind: true,
            },
          }
        : {}),
      ...(permissions.includes("yomni.agent-tools.manage" as never)
        ? {
            management: {
              contract: "yomni.agent-tools.management",
              apiVersion: 1,
              autoBind: true,
            },
          }
        : {}),
    };
    // Execution-only consumers deliberately do not request the read service.
    if (!permissions.includes("yomni.agent-tools.read" as never))
      delete (consumes as Partial<typeof consumes>).catalog;
    runtime.add({
      manifest: { ...bare(id), permissions, consumes },
      load: async () => ({
        activate: async (host) => {
          hosts.set(id, host);
          handles.set(id, host.services!);
        },
      }),
    });
  }
  if (options.commands) {
    enabled.add("test.commands");
    const declarations = options.commands.map(
      ({ run: _run, ...definition }) => definition,
    );
    runtime.add({
      manifest: {
        ...bare("test.commands"),
        contributions: ["commands"],
        permissions: [
          ...new Set(
            options.commands.flatMap(
              (command) => command.requiredPermissions ?? [],
            ),
          ),
        ],
        declarations: { provides: { commands: declarations } },
      },
      load: async () => ({
        activate: async () => ({ commands: options.commands }),
      }),
    });
  }
  const startup = new Set(
    [...enabled].filter(
      (id) =>
        id !== providerId &&
        !options.hookSources?.some((source) => source.manifest.id === id),
    ),
  );
  await runtime.reconcile(enabled, {}, startup);
  expect(
    runtime
      .list()
      .filter((entry) => startup.has(entry.manifest.id))
      .map((entry) => [entry.manifest.id, entry.state, entry.error]),
  ).toEqual(
    expect.arrayContaining([
      [manager.id, "active", undefined],
      ["test.consumer", "active", undefined],
    ]),
  );
  const client = (id = "test.consumer") =>
    new AgentToolsClient(handles.get(id)!);
  const context = (
    controller = new AbortController(),
    runId = "run",
  ): ToolContext => ({
    projectId: "project",
    sessionId: "session",
    runId,
    signal: controller.signal,
  });
  return {
    root,
    runtime,
    enabled,
    startup,
    loaded,
    handles,
    hosts,
    client,
    context,
  };
}
function hookSource(
  id: string,
  hooks: readonly ToolHookContribution[],
  permissions = ["yomni.tools.intercept", "yomni.runs.observe"],
): PluginSource {
  return {
    manifest: {
      ...bare(id),
      permissions,
      provides: {
        [`${id}.tool-guards`]: TOOL_GUARDS_CONTRACT,
        [`${id}.tool-results`]: TOOL_RESULTS_CONTRACT,
      },
    },
    load: async () =>
      bindPluginModule({
        activate: async (host) => ({
          services: createToolHookProviders(host, hooks),
        }),
      }),
  };
}
describe("Agent tools owner through standard services", () => {
  it("detaches settings results while making scoped preference writes and resets immediately visible", async () => {
    const f = await fixture([
      { definition: definition(), execute: async () => "read" },
      {
        definition: definition("write", ["yomni.fs.write"]),
        execute: async () => "write",
      },
    ]);
    const scope = { projectId: "project", sessionId: "session" };
    const key = JSON.stringify([scope.projectId, scope.sessionId]);
    const client = f.client().withScope(scope);
    await f.client().setLoadingMode(["read", "write"], "resident");
    await f.client().setToolsEnabled(["read"], false, { projectId: "project" });
    const first = await client.settings();
    expect(
      first.tools.find((tool) => tool.definition.id === "read"),
    ).toMatchObject({
      enabled: false,
      scopeSource: "project",
      scopeOverride: null,
    });
    expect(first.disabledTools).toEqual(["read"]);
    expect(first.residentCount).toBe(1);
    const read = first.tools.find((tool) => tool.definition.id === "read")!;
    expect(Object.isFrozen(read.definition)).toBe(false);
    read.definition.description = "Caller mutation";
    (
      read.definition.inputSchema.properties as Record<string, { type: string }>
    ).path!.type = "number";
    (first.disabledTools as string[]).push("write");
    const second = await client.settings();
    expect(
      second.tools.find((tool) => tool.definition.id === "read")!.definition,
    ).toMatchObject({
      description: "Description read",
      inputSchema: { properties: { path: { type: "string" } } },
    });
    expect(second.disabledTools).toEqual(["read"]);
    await client.setToolsEnabled(["read"], true, scope);
    expect((await client.settings()).residentCount).toBe(2);
    await client.setLoadingMode("read", "off", key);
    await client.setOwnerEnabled(providerId, false, key);
    const disabled = await client.settings();
    expect(disabled.disabledOwners).toEqual([providerId]);
    expect(disabled.disabledTools).toEqual(["read"]);
    expect(disabled.residentCount).toBe(0);
    await client.setOwnerEnabled(providerId, null, key);
    await client.setLoadingMode("read", null, key);
    await client.setToolsEnabled(["read"], null, scope);
    expect((await client.settings()).residentCount).toBe(1);
    expect(disabled.residentCount).toBe(0);
  });
  it("refreshes in-place contextual metadata while retaining registration and activation isolation", async () => {
    const metadata = definition();
    const contextual = {
      ...definition("contextual"),
      description: "Context first",
    };
    const f = await fixture(
      [
        { definition: metadata, execute: async () => "read" },
        {
          definition: definition("contextual"),
          definitionForContext: () => contextual,
          execute: async () => "contextual",
        },
      ],
      {
        providerManifest: {
          ...bare(providerId),
          permissions: ["yomni.fs.read"],
          provides: {
            "example.tools.provider": {
              contract: "yomni.tools.provider",
              apiVersion: 1,
              transport: "reference",
            },
          },
        },
      },
    );
    const client = f
      .client()
      .withScope({ projectId: "project", sessionId: "session" });
    const first = await client.settings();
    const description = (snapshot: typeof first, id: string) =>
      snapshot.tools.find((tool) => tool.definition.id === id)?.definition
        .description;
    expect(description(first, "read")).toBe("Description read");
    expect(description(first, "contextual")).toBe("Context first");
    // The ordinary SDK provider copies registered metadata, while its explicit
    // context callback may return a changed object even under the same revision.
    metadata.description = "External registration object changed";
    contextual.description = "Same provider, updated description";
    const updated = await client.settings();
    expect(description(updated, "read")).toBe("Description read");
    expect(description(updated, "contextual")).toBe(contextual.description);
    expect(description(first, "contextual")).toBe("Context first");
    f.enabled.delete(providerId);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect((await client.settings()).tools).toEqual([]);
    metadata.description = "Reactivated provider";
    contextual.description = "Reactivated context";
    f.enabled.add(providerId);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    const reactivated = await client.settings();
    expect(description(reactivated, "read")).toBe("Reactivated provider");
    expect(description(reactivated, "contextual")).toBe("Reactivated context");
    expect(description(updated, "contextual")).toBe(
      "Same provider, updated description",
    );
    expect(f.loaded).toHaveBeenCalledTimes(2);
  });
  it("shares unchanged immutable execution metadata without sharing another role's projection", async () => {
    const f = await fixture([
      { definition: definition(), execute: async () => "read" },
      {
        definition: definition("write", ["yomni.fs.write"]),
        execute: async () => "write",
      },
    ]);
    await f.client().setApprovalMode("full");
    const context = f.context();
    const handle = f.handles.get("test.consumer")!.execution!;
    const scope = {
      projectId: context.projectId,
      sessionId: context.sessionId,
      signal: context.signal,
    };
    const initial = (await handle.call(
      "open",
      {
        context: {
          projectId: context.projectId,
          sessionId: context.sessionId,
          runId: context.runId,
        },
        allowedToolIds: ["read"],
        lifetime: context.signal,
      },
      scope,
    )) as AgentToolsExecutionSnapshot;
    const result = (await handle.call(
      "execute",
      {
        id: initial.id,
        call: { id: "read", name: "read", input: { path: "file" } },
      },
      scope,
    )) as AgentToolsExecutionResult;
    expect(result.catalog).toBe(initial.catalog);
    expect(result.definitions).toBe(initial.definitions);
    expect(result.owners).toBe(initial.owners);
    expect(Object.isFrozen(initial.catalog)).toBe(true);
    expect(Object.isFrozen(initial.catalog[0]!.inputSchema)).toBe(true);
    expect(Reflect.set(initial.catalog[0]!.inputSchema, "required", [])).toBe(
      false,
    );
    expect(initial.catalog[0]!.inputSchema.required).toEqual(["path"]);
    const other = await f
      .client()
      .openExecutor(
        { ...context, runId: "other-role" },
        { allowedToolIds: ["write"] },
      );
    expect(other.catalog().map((tool) => tool.id)).toEqual(["write"]);
    expect(initial.catalog.map((tool) => tool.id)).toEqual(["read"]);
    const projected = other.catalog();
    expect(other.catalog()).toBe(projected);
    expect(other.definitions()).toBe(other.definitions());
    await other.execute(
      { id: "write", name: "write", input: { path: "file" } },
      { ...context, runId: "other-role" },
    );
    expect(other.catalog()).toBe(projected);
    await other.close();
    await handle.call("close", { id: initial.id }, scope);
  });
  it("updates a stable projection after live loading-mode and provider availability changes", async () => {
    const f = await fixture();
    await f.client().setApprovalMode("full");
    const context = f.context(),
      executor = await f.client().openExecutor(context);
    const originalCatalog = executor.catalog(),
      originalDefinitions = executor.definitions();
    expect(originalDefinitions.map((tool) => tool.id)).not.toContain("read");
    await f.client().setLoadingMode("read", "resident");
    await executor.execute(
      { id: "resident", name: "read", input: { path: "file" } },
      context,
    );
    expect(executor.definitions().map((tool) => tool.id)).toContain("read");
    expect(executor.definitions()).toBe(executor.definitions());
    expect(originalDefinitions.map((tool) => tool.id)).not.toContain("read");
    await f.client().setToolsEnabled(["read"], false);
    expect(
      await executor.execute(
        { id: "off", name: "read", input: { path: "file" } },
        context,
      ),
    ).toContain("error");
    expect(executor.catalog()).toEqual([]);
    await f.client().setToolsEnabled(["read"], true);
    await executor.execute(
      { id: "on", name: "read", input: { path: "file" } },
      context,
    );
    expect(executor.catalog().map((tool) => tool.id)).toEqual(["read"]);
    f.enabled.delete(providerId);
    expect(
      JSON.parse(
        await executor.execute(
          { id: "disabled", name: "read", input: { path: "file" } },
          context,
        ),
      ),
    ).toHaveProperty("error");
    expect(executor.catalog().map((tool) => tool.id)).not.toContain("read");
    expect(originalCatalog.map((tool) => tool.id)).toEqual(["read"]);
    await executor.close();
  });
  it("publishes changed dynamic definitions and opaque availability without mutating earlier snapshots", async () => {
    let visible = true,
      description = "First";
    const f = await fixture([], {
      dynamic: () => [
        { definition: definition("check"), execute: async () => "check" },
        {
          definition: { ...definition("conditional"), description },
          isAvailable: () => visible,
          execute: async () => "conditional",
        },
      ],
    });
    await f.client().setApprovalMode("full");
    const context = f.context(),
      executor = await f.client().openExecutor(context);
    const original = executor.catalog();
    const client = f.client().withScope({
      projectId: context.projectId,
      sessionId: context.sessionId,
    });
    const originalSettings = await client.settings();
    visible = false;
    expect(
      (await client.settings()).tools.map((tool) => tool.definition.id),
    ).toEqual(["check"]);
    await executor.execute(
      { id: "hidden", name: "check", input: { path: "file" } },
      context,
    );
    expect(executor.catalog().map((tool) => tool.id)).toEqual(["check"]);
    visible = true;
    description = "Updated";
    expect(
      (await client.settings()).tools.find(
        (tool) => tool.definition.id === "conditional",
      )?.definition.description,
    ).toBe("Updated");
    expect(
      originalSettings.tools.find(
        (tool) => tool.definition.id === "conditional",
      )?.definition.description,
    ).toBe("First");
    await executor.execute(
      { id: "changed", name: "check", input: { path: "file" } },
      context,
    );
    expect(
      executor.catalog().find((tool) => tool.id === "conditional")?.description,
    ).toBe("Updated");
    expect(
      original.find((tool) => tool.id === "conditional")?.description,
    ).toBe("First");
    await executor.close();
  });
  it("refreshes declined and retained-result tools independently for each execution", async () => {
    const f = await fixture([
      {
        definition: definition(),
        execute: async () => ({ text: "x".repeat(30_000) }),
      },
    ]);
    const context = f.context(),
      declined = await f.client().openExecutor(context);
    const initial = declined.catalog();
    const denied = declined.execute(
      { id: "deny", name: "read", input: { path: "file" } },
      context,
    );
    await vi.waitFor(async () =>
      expect((await f.client().approvals()).pending).toHaveLength(1),
    );
    await f
      .client()
      .resolveApproval((await f.client().approvals()).pending[0]!.id, false);
    expect(JSON.parse(await denied)).toHaveProperty("reason", "user_rejected");
    expect(declined.catalog().map((tool) => tool.id)).not.toContain("read");
    expect(initial.map((tool) => tool.id)).toContain("read");
    await f.client().setApprovalMode("full");
    const nextContext = { ...context, runId: "retained" };
    const retained = await f.client().openExecutor(nextContext);
    const beforeRetained = retained.catalog();
    expect(beforeRetained.map((tool) => tool.id)).toEqual(["read"]);
    await retained.execute(
      { id: "large", name: "read", input: { path: "file" } },
      nextContext,
      900,
    );
    expect(retained.catalog().map((tool) => tool.id)).toContain(
      "tool_result_read",
    );
    expect(retained.definitions().map((tool) => tool.id)).toContain(
      "tool_result_read",
    );
    expect(beforeRetained.map((tool) => tool.id)).not.toContain(
      "tool_result_read",
    );
    expect(declined.catalog().map((tool) => tool.id)).not.toContain(
      "tool_result_read",
    );
    await Promise.all([declined.close(), retained.close()]);
  });
  it("refreshes a snapshot when an optional permission provider is disabled without a catalog event", async () => {
    const permission = {
      id: "example.access.read",
      title: "Read example data",
      description: "Read example data",
      scope: "global" as const,
    };
    const accessId = "example.access";
    const tools = [
      { definition: definition(), execute: async () => "read" },
      {
        definition: definition("custom", [permission.id]),
        execute: async () => "custom",
      },
    ];
    const access: PluginSource = {
      manifest: {
        ...bare(accessId),
        contributions: ["permissions"],
        permissions: [permission.id],
        declarations: { provides: { permissions: [permission] } },
      },
      load: async () => ({
        activate: async () => ({ permissions: [permission] }),
      }),
    };
    const f = await fixture(tools, {
      hookSources: [access],
      providerManifest: {
        ...bare(providerId),
        permissions: ["yomni.fs.read", permission.id],
        optionalPermissions: [permission.id],
        tools: tools.map((tool) => tool.definition),
        consumes: {
          toolAuthorizations: {
            contract: "yomni.tools.authorizations",
            apiVersion: 1,
            transport: "reference",
            autoBind: true,
            optional: true,
            bindingMode: "dynamic",
          },
        },
        provides: {
          "example.tools.provider": {
            contract: "yomni.tools.provider",
            apiVersion: 1,
            transport: "reference",
          },
        },
      },
    });
    f.startup.add(accessId);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    await f.client().setApprovalMode("full");
    const context = f.context();
    const executor = await f.client().openExecutor(context);
    const original = executor.catalog();
    expect(original.map((tool) => tool.id)).toContain("custom");
    await executor.execute(
      { id: "custom", name: "custom", input: { path: "file" } },
      context,
    );
    expect(f.hosts.get(providerId)!.grantedPermissions.has(permission.id)).toBe(
      true,
    );
    f.enabled.delete(accessId);
    expect(f.runtime.available(providerId)).toBe(true);
    expect(f.hosts.get(providerId)!.grantedPermissions.has(permission.id)).toBe(
      false,
    );
    expect(
      await executor.execute(
        { id: "withdrawn", name: "custom", input: { path: "file" } },
        context,
      ),
    ).toContain("error");
    expect(executor.catalog().map((tool) => tool.id)).not.toContain("custom");
    expect(original.map((tool) => tool.id)).toContain("custom");
    await executor.close();
  });
  it("keeps warm tool and hook operations on provider lookups and observes immediate disable", async () => {
    const reads = vi.fn<(pluginId?: string) => void>();
    const execute = vi.fn(async () => "read result");
    const guard = vi.fn(async () => true);
    const f = await fixture([{ definition: definition(), execute }], {
      catalogReads: reads,
      hookSources: [hookSource("example.policy", [{ id: "policy", guard }])],
    });
    await f.client().setApprovalMode("full");
    const context = f.context();
    const executor = await f.client().openExecutor(context);
    await executor.execute(
      { id: "cold", name: "read", input: { path: "file" } },
      context,
    );
    await Promise.resolve();
    reads.mockClear();
    await executor.execute(
      { id: "warm", name: "read", input: { path: "file" } },
      context,
    );
    expect(reads.mock.calls.filter(([id]) => id === undefined)).toHaveLength(0);
    expect(reads.mock.calls.some(([id]) => id === providerId)).toBe(true);
    expect(reads.mock.calls.some(([id]) => id === "example.policy")).toBe(true);
    expect(guard).toHaveBeenCalledTimes(2);
    f.enabled.delete(providerId); // The opaque switch has no catalog notification.
    expect(
      await executor.execute(
        { id: "disabled", name: "read", input: { path: "file" } },
        context,
      ),
    ).toContain("error");
    expect(execute).toHaveBeenCalledTimes(2);
    await executor.close();
  });
  it("rejects direct callers and forged issuers before any verification service or tool callback runs", async () => {
    const actors = new Map<string, PluginContext>();
    const claim = vi.fn(async () => ({
      signal: new AbortController().signal,
      permissionBudget: ["yomni.fs.read"],
      readOnly: false,
    }));
    const family = {
      contract: "yomni.tools.provider",
      apiVersion: 1,
      transport: "reference" as const,
    };
    const issuerFamily = {
      contract: "yomni.tools.authorizations",
      apiVersion: 1,
      transport: "reference" as const,
    };
    const source = (
      id: string,
      permissions: string[],
      offered = false,
    ): PluginSource => ({
      manifest: {
        ...bare(id),
        permissions,
        consumes: {
          tools: {
            ...family,
            optional: true,
            autoBind: true,
            bindingMode: "dynamic",
          },
        },
        ...(offered ? { provides: { [`${id}.verify`]: issuerFamily } } : {}),
      },
      load: async () => ({
        activate: async (host) => {
          actors.set(id, host);
          return offered
            ? {
                services: {
                  [`${id}.verify`]: {
                    ...issuerFamily,
                    methods: { claim: { call: claim } },
                  },
                },
              }
            : {};
        },
      }),
    });
    const sources = [
      source("example.direct", ["yomni.fs.read"]),
      source("example.fake-issuer", [], true),
      source("example.no-offer", ["yomni.agent-tools.authorize"]),
    ];
    const execute = vi.fn(async () => "normal");
    const f = await fixture([{ definition: definition(), execute }], {
      hookSources: sources,
    });
    await f.client().setApprovalMode("full");
    const context = f.context(),
      executor = await f.client().openExecutor(context);
    expect(
      JSON.parse(
        await executor.execute(
          { id: "normal", name: "read", input: { path: "file" } },
          context,
        ),
      ),
    ).toBe("normal");
    for (const source of sources) {
      await f.runtime.demand(source.manifest.id);
      const handle = actors.get(source.manifest.id)!.services!.tools!;
      const catalog = (await handle.call("catalog", {})) as {
        revision: string;
      };
      await expect(
        handle.call(
          "prepare",
          {
            authorization: "forged",
            tool: "read",
            revision: catalog.revision,
            input: { path: "file" },
            context: {
              projectId: "project",
              sessionId: "session",
              runId: "run",
            },
            lifetime: context.signal,
          },
          { projectId: "project", sessionId: "session" },
        ),
      ).rejects.toThrow(/authoriz|verification/);
    }
    expect(claim).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    await executor.close();
  });
  it("delegates a custom permission through approval without granting it to the Run or manager", async () => {
    const permission = {
      id: "example.capability.use",
      title: "Use custom capability",
      description: "Use a custom operation",
      scope: "global" as const,
    };
    const provider: PluginSource = {
      manifest: {
        ...bare("example.capability"),
        contributions: ["permissions"],
        permissions: [permission.id],
        declarations: { provides: { permissions: [permission] } },
      },
      load: async () => ({
        activate: async () => ({ permissions: [permission] }),
      }),
    };
    const command = vi.fn(async (_input, execution) => ({
      project: execution.context.projectId,
      session: execution.context.sessionId,
      run: execution.context.runId,
    }));
    const f = await fixture(
      [
        {
          definition: definition("custom", [permission.id]),
          execute: (input) =>
            yomni.command.execute("test.commands.custom", input),
        },
      ],
      {
        hookSources: [provider],
        commands: [
          {
            id: "test.commands.custom",
            title: "Custom operation",
            visibility: "public",
            requiredPermissions: [permission.id],
            inputSchema: { type: "object" },
            run: command,
          },
        ],
      },
    );
    await f.client().setApprovalMode("smart");
    const context = f.context();
    const executor = await f.client().openExecutor(context, {
      restrictions: { permissionBudget: [permission.id] },
    });
    expect(executor.catalog().map((tool) => tool.id)).toEqual(["custom"]);
    expect(f.loaded).not.toHaveBeenCalled();
    const pending = executor.execute(
      { id: "custom", name: "custom", input: { path: "file" } },
      context,
    );
    await vi.waitFor(async () =>
      expect((await f.client().approvals()).pending).toHaveLength(1),
    );
    expect(command).not.toHaveBeenCalled();
    const caller = f.hosts.get("test.consumer")!;
    expect(caller.grantedPermissions.has(permission.id)).toBe(false);
    expect(
      caller.catalog!.list().find((row) => row.manifest.id === manager.id)!
        .grantedPermissions,
    ).not.toContain(permission.id);
    expect(f.hosts.get(providerId)!.grantedPermissions.has(permission.id)).toBe(
      true,
    );
    await f
      .client()
      .resolveApproval((await f.client().approvals()).pending[0]!.id, true);
    expect(JSON.parse(await pending)).toEqual({
      project: "project",
      session: "session",
      run: "run",
    });
    expect(command).toHaveBeenCalledTimes(1);
    const readonly = await f
      .client()
      .openExecutor(context, { restrictions: { readOnly: true } });
    expect(readonly.catalog()).toEqual([]); // An unpublished effect is never guessed from the permission name.
    expect(
      await readonly.execute(
        { id: "readonly", name: "custom", input: { path: "file" } },
        context,
      ),
    ).toContain("error");
    expect(command).toHaveBeenCalledTimes(1);
    await Promise.all([executor.close(), readonly.close()]);
  });
  it("reads canonical cleanup quarantine through an optional service and never clears pending owners on disconnect", async () => {
    let pending = [providerId];
    let reads = 0;
    const permission = {
      id: "yomni.agent-support.read",
      title: "Read support",
      description: "Read support metadata",
      scope: "global" as const,
    };
    const contract = {
      contract: "yomni.agent-support.cleanup-catalog",
      apiVersion: 1,
    };
    const cleanup: PluginSource = {
      manifest: {
        ...bare("yomni.agent-support"),
        contributions: ["permissions"],
        permissions: [permission.id],
        declarations: { provides: { permissions: [permission] } },
        provides: { "yomni.agent-support.cleanup-catalog": contract },
      },
      load: async () => ({
        activate: async () => ({
          permissions: [permission],
          services: {
            "yomni.agent-support.cleanup-catalog": {
              ...contract,
              methods: {
                pendingOwners: {
                  requiredPermissions: [permission.id],
                  call: async () => {
                    ++reads;
                    return [...pending];
                  },
                },
              },
            },
          },
        }),
      }),
    };
    const execute = vi.fn(async (input) => input);
    const f = await fixture([{ definition: definition(), execute }], {
      hookSources: [cleanup],
    });
    const caller = f.hosts.get("test.consumer")!;
    const managerGeneration = caller
      .catalog!.list()
      .find((row) => row.manifest.id === manager.id)!.generation;
    expect(f.runtime.available(manager.id)).toBe(true);
    expect(f.runtime.available(cleanup.manifest.id)).toBe(false);
    await f.client().setApprovalMode("full");
    const context = f.context();
    const executor = await f.client().openExecutor(context);
    expect(executor.catalog()).toEqual([]);
    expect(f.loaded).not.toHaveBeenCalled();
    pending = [];
    expect(
      JSON.parse(
        await executor.execute(
          { id: "ready", name: "read", input: { path: "file" } },
          context,
        ),
      ),
    ).toEqual({ path: "file" });
    await f.client().setApprovalMode("ask");
    const approving = executor.execute(
      { id: "approval", name: "read", input: { path: "file" } },
      context,
    );
    await vi.waitFor(async () =>
      expect((await f.client().approvals()).pending).toHaveLength(1),
    );
    pending = [providerId];
    await f
      .client()
      .resolveApproval((await f.client().approvals()).pending[0]!.id, true);
    expect(await approving).toContain("TOOL_CHANGED");
    expect(execute).toHaveBeenCalledTimes(1);
    await f.client().setApprovalMode("full");
    pending = [providerId];
    expect(
      await executor.execute(
        { id: "pending", name: "read", input: { path: "file" } },
        context,
      ),
    ).toContain("error");
    f.enabled.delete(cleanup.manifest.id);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect(f.runtime.available(manager.id)).toBe(true);
    expect(
      await executor.execute(
        { id: "disconnected", name: "read", input: { path: "file" } },
        context,
      ),
    ).toContain("error");
    pending = [];
    f.enabled.add(cleanup.manifest.id);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect(
      JSON.parse(
        await executor.execute(
          { id: "reconnected", name: "read", input: { path: "file" } },
          context,
        ),
      ),
    ).toEqual({ path: "file" });
    expect(f.loaded).toHaveBeenCalledTimes(1);
    expect(reads).toBeGreaterThan(3);
    expect(
      caller.catalog!.list().find((row) => row.manifest.id === manager.id)!
        .generation,
    ).toBe(managerGeneration);
    await executor.close();
  });
  it("intersects additional execution restrictions with real caller policy without changing another run's catalog", async () => {
    const f = await fixture([
      { definition: definition(), execute: async () => "read" },
      {
        definition: definition("write", ["yomni.fs.write"]),
        execute: async () => "write",
      },
    ]);
    await f.client().setApprovalMode("full");
    const context = f.context();
    const full = await f.client().openExecutor(context);
    const limited = await f.client().openExecutor(context, {
      restrictions: { permissionBudget: ["yomni.fs.read"], readOnly: true },
    });
    expect(limited.catalog().map((definition) => definition.id)).toEqual([
      "read",
    ]);
    expect(full.catalog().map((definition) => definition.id)).toEqual([
      "read",
      "write",
    ]);
    expect(
      await limited.execute(
        { id: "no-write", name: "write", input: { path: "file" } },
        context,
      ),
    ).toContain("error");
    expect(
      JSON.parse(
        await limited.execute(
          { id: "read", name: "read", input: { path: "file" } },
          context,
        ),
      ),
    ).toBe("read");
    const narrowed = await f.hosts.get("test.consumer")!.withCallPolicy!(
      {
        permissionBudget: ["yomni.agent-tools.execute", "yomni.fs.read"],
        readOnly: true,
      },
      () =>
        f.client().openExecutor(context, {
          restrictions: {
            permissionBudget: ["yomni.fs.write"],
            readOnly: false,
          },
        }),
    );
    expect(narrowed.catalog()).toEqual([]);
    expect(
      await narrowed.execute(
        { id: "no-widen", name: "write", input: { path: "file" } },
        context,
      ),
    ).toContain("error");
    expect(
      JSON.parse(
        await full.execute(
          { id: "full", name: "write", input: { path: "file" } },
          context,
        ),
      ),
    ).toBe("write");
    await Promise.all([full.close(), limited.close(), narrowed.close()]);
  });
  it("discovers standard hook groups, keeps guard ordering and observes denied and successful results without replacing them", async () => {
    const order: string[] = [];
    const observations: string[] = [];
    const execute = vi.fn(async () => {
      order.push("execute");
      return "done";
    });
    const first = hookSource("example.early", [
      {
        id: "policy",
        order: -1,
        guard: async (request) => {
          order.push("early");
          expect(request.context.projectId).toBe("project");
          expect(request.context.runId).toBe("run");
          return (request.call.input as { path: string }).path === "deny"
            ? "blocked by policy"
            : true;
        },
        result: async (event) => {
          observations.push(event.content);
          throw new Error("Observer failed");
        },
      },
    ]);
    const last = hookSource("example.late", [
      {
        id: "policy",
        order: 1,
        toolNames: ["read"],
        guard: async () => {
          order.push("late");
          return true;
        },
      },
    ]);
    const f = await fixture([{ definition: definition(), execute }], {
      hookSources: [last, first],
    });
    expect(f.runtime.available(first.manifest.id)).toBe(false);
    const context = f.context();
    const executor = await f.client().openExecutor(context);
    const denied = await executor.execute(
      { id: "denied", name: "read", input: { path: "deny" } },
      context,
    );
    expect(denied).toContain("TOOL_POLICY_DENIED");
    expect(order).toEqual(["early"]);
    expect((await f.client().approvals()).pending).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
    expect(observations).toEqual([denied]);
    order.length = 0;
    await f.client().setApprovalMode("full");
    const success = await executor.execute(
      { id: "allowed", name: "read", input: { path: "allow" } },
      context,
    );
    expect(JSON.parse(success)).toBe("done");
    expect(order).toEqual(["early", "late", "execute"]);
    expect(observations).toEqual([denied, success]);
    await executor.close();
  });
  it("cancels an old hook generation and waits for the real callback before disposal", async () => {
    let entered!: () => void;
    let finish!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let signal!: AbortSignal;
    let disposed = false;
    let block = false;
    const source = hookSource("example.policy", [
      {
        id: "guard",
        guard: async (request) => {
          if (block) return "new generation blocks";
          signal = request.context.signal;
          entered();
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
          expect(disposed).toBe(false);
          return true;
        },
      },
    ]);
    const load = source.load;
    source.load = async () => {
      const module = await load();
      return {
        ...module,
        activate: async (host) => {
          host.lifetime.defer(() => {
            disposed = true;
          });
          return module.activate(host);
        },
      };
    };
    const f = await fixture(undefined, { hookSources: [source] });
    await f.client().setApprovalMode("full");
    const context = f.context(),
      executor = await f.client().openExecutor(context);
    const running = executor.execute(
      { id: "old", name: "read", input: { path: "file" } },
      context,
    );
    await ready;
    f.enabled.delete(source.manifest.id);
    const stopping = f.runtime.reconcile(f.enabled, {}, f.startup);
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    expect(disposed).toBe(false);
    finish();
    expect(await running).toContain("error");
    await stopping;
    expect(disposed).toBe(true);
    expect(
      await executor.execute(
        { id: "disabled", name: "read", input: { path: "file" } },
        context,
      ),
    ).toBe('{"path":"file"}');
    block = true;
    f.enabled.add(source.manifest.id);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect(
      await executor.execute(
        { id: "new", name: "read", input: { path: "file" } },
        context,
      ),
    ).toContain("new generation blocks");
    await executor.close();
  });
  it("routes hook callbacks through real command scope and preserves inherited read-only policy", async () => {
    const read = vi.fn(async (_input, execution) => ({
      projectId: execution.context.projectId,
      sessionId: execution.context.sessionId,
      runId: execution.context.runId,
    }));
    const write = vi.fn(async () => "written");
    const hook = hookSource(
      "example.policy",
      [
        {
          id: "commands",
          guard: async (request) => {
            const scope = await yomni.command.execute("test.commands.read", {});
            expect(scope).toEqual({
              projectId: "project",
              sessionId: "session",
              runId: "run",
            });
            if ((request.call.input as { path: string }).path === "write")
              await yomni.command.execute("test.commands.write", {});
            return true;
          },
        },
      ],
      [
        "yomni.tools.intercept",
        "yomni.runs.observe",
        "yomni.fs.read",
        "yomni.fs.write",
      ],
    );
    const source = {
      ...hook,
      manifest: {
        ...hook.manifest,
        declarations: {
          consumes: {
            commands: ["read", "write"].map((id) => ({
              id: `test.commands.${id}`,
              reason: "Run policy commands",
            })),
          },
        },
      },
    };
    const command = (
      id: string,
      permission: string,
      readOnly: boolean,
      run: PluginCommandContribution["run"],
    ): PluginCommandContribution => ({
      id: `test.commands.${id}`,
      title: id,
      visibility: "public",
      inputSchema: { type: "object" },
      requiredPermissions: [permission],
      readOnly,
      run,
    });
    const f = await fixture(undefined, {
      hookSources: [source],
      commands: [
        command("read", "yomni.fs.read", true, read),
        command("write", "yomni.fs.write", false, write),
      ],
    });
    await f.client().setApprovalMode("full");
    const context = f.context();
    const full = await f.client().openExecutor(context);
    expect(
      JSON.parse(
        await full.execute(
          { id: "normal", name: "read", input: { path: "read" } },
          context,
        ),
      ),
    ).toEqual({ path: "read" });
    const readonly = await f
      .client()
      .openExecutor(context, { restrictions: { readOnly: true } });
    expect(
      await readonly.execute(
        { id: "denied", name: "read", input: { path: "write" } },
        context,
      ),
    ).toContain("error");
    expect(read).toHaveBeenCalledTimes(2);
    expect(write).not.toHaveBeenCalled();
    await Promise.all([full.close(), readonly.close()]);
  });
  it("keeps one dynamic provider's identical tool IDs in independent business scopes and withdraws only the changed scope", async () => {
    let revisionA = 1;
    const disposed = { a: 0, b: 0 },
      executed = { a: 0, b: 0 };
    const f = await fixture([], {
      dynamic: (context) => {
        const project = context?.projectId === "b" ? "b" : "a";
        const key = project === "a" ? "alpha" : "beta";
        return [
          {
            definition: {
              ...definition("same"),
              description: `${project}-${project === "a" ? revisionA : 1}`,
              inputSchema: {
                type: "object",
                properties: { [key]: { type: "string" } },
                required: [key],
                additionalProperties: false,
              },
            },
            prepare: async (input) => ({
              input,
              preview: { project },
              dispose: () => {
                disposed[project] += 1;
              },
            }),
            execute: async (input) => {
              executed[project] += 1;
              return { project, input };
            },
          },
        ];
      },
    });
    const a = { ...f.context(), projectId: "a", sessionId: "sa", runId: "ra" },
      b = { ...f.context(), projectId: "b", sessionId: "sb", runId: "rb" };
    const [ea, eb] = await Promise.all([
      f.client().openExecutor(a),
      f.client().openExecutor(b),
    ]);
    expect(
      ea.catalog().find((tool) => tool.id === "same")?.inputSchema.required,
    ).toEqual(["alpha"]);
    expect(
      eb.catalog().find((tool) => tool.id === "same")?.inputSchema.required,
    ).toEqual(["beta"]);
    const pa = ea.execute({ id: "ca", name: "same", input: { alpha: "A" } }, a),
      pb = eb.execute({ id: "cb", name: "same", input: { beta: "B" } }, b);
    await vi.waitFor(async () =>
      expect((await f.client().approvals()).pending).toHaveLength(2),
    );
    await f.client().settings({ scope: { projectId: "b", sessionId: "sb" } });
    expect((await f.client().approvals()).pending).toHaveLength(2);
    expect(disposed).toEqual({ a: 0, b: 0 });
    revisionA += 1;
    await f.client().settings({ scope: { projectId: "a", sessionId: "sa" } });
    await vi.waitFor(async () =>
      expect(
        (await f.client().approvals()).pending.map((request) => request.runId),
      ).toEqual(["rb"]),
    );
    expect(JSON.parse(await pa)).toHaveProperty("error");
    expect(executed.a).toBe(0);
    await vi.waitFor(() => expect(disposed.a).toBe(1));
    expect(disposed.b).toBe(0);
    await f
      .client()
      .resolveApproval((await f.client().approvals()).pending[0]!.id, true);
    expect(JSON.parse(await pb)).toEqual({
      project: "b",
      input: { beta: "B" },
    });
    expect(executed.b).toBe(1);
    expect(f.loaded).toHaveBeenCalledTimes(1);
    const freshA = await f.client().openExecutor({ ...a, runId: "ra2" });
    await f.client().setApprovalMode("full");
    expect(
      JSON.parse(
        await freshA.execute(
          { id: "ca2", name: "same", input: { alpha: "A2" } },
          { ...a, runId: "ra2" },
        ),
      ),
    ).toEqual({ project: "a", input: { alpha: "A2" } });
    await Promise.all([ea.close(), eb.close(), freshA.close()]);
  });
  it("resolves atomic global/project/session switches independently from loading modes", async () => {
    const f = await fixture();
    await f.client().setToolsEnabled(["read"], false);
    await f.client().setToolsEnabled(["read"], true, { projectId: "p" });
    await f
      .client()
      .setToolsEnabled(["read"], false, { projectId: "p", sessionId: "s" });
    expect(
      (await f.client().settings({ scope: { projectId: "p" } })).tools[0],
    ).toMatchObject({
      scopeEnabled: true,
      scopeSource: "project",
      scopeOverride: true,
      loadingMode: "on-demand",
    });
    expect(
      (await f.client().settings({ scope: { projectId: "p", sessionId: "s" } }))
        .tools[0],
    ).toMatchObject({
      scopeEnabled: false,
      scopeSource: "overlay",
      scopeOverride: false,
    });
    await f
      .client()
      .setToolsEnabled(["read"], null, { projectId: "p", sessionId: "s" });
    expect(
      (await f.client().settings({ scope: { projectId: "p", sessionId: "s" } }))
        .tools[0],
    ).toMatchObject({
      scopeEnabled: true,
      scopeSource: "project",
      scopeOverride: null,
    });
    await f.client().setApprovalMode("full");
    const blocked = await f
      .client()
      .openExecutor({ ...f.context(), projectId: "q" });
    expect(blocked.catalog()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "read" })]),
    );
    const allowed = await f
      .client()
      .openExecutor({ ...f.context(), projectId: "p", sessionId: "s" });
    expect(allowed.catalog()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "read" })]),
    );
    await Promise.all([blocked.close(), allowed.close()]);
  });
  it("keeps large retained results across idle runs until the actual caller generation ends, without sharing another project's results", async () => {
    const largeText = "x".repeat(9 * 1024 * 1024);
    const full = JSON.stringify({ text: largeText });
    const f = await fixture([
      {
        definition: definition(),
        execute: async () => ({ text: largeText }),
      },
    ]);
    await f.client().setApprovalMode("full");
    const context = f.context(),
      first = await f.client().openExecutor(context);
    const value = JSON.parse(
      await first.execute(
        { id: "first", name: "read", input: { path: "file" } },
        context,
        900,
      ),
    );
    vi.useFakeTimers();
    try {
      await first.close();
      await vi.advanceTimersByTimeAsync(31 * 60_000);
    } finally {
      vi.useRealTimers();
    }
    const nextContext = { ...context, runId: "next" },
      next = await f.client().openExecutor(nextContext);
    expect(
      JSON.parse(
        await next.execute(
          {
            id: "read-ref",
            name: "tool_result_read",
            input: {
              resultRef: value.resultRef,
              offset: full.length - 12,
              length: 20,
            },
          },
          nextContext,
        ),
      ),
    ).toMatchObject({ content: full.slice(-12), hasMore: false });
    const otherContext = { ...nextContext, projectId: "other" },
      other = await f.client().openExecutor(otherContext);
    expect(
      JSON.parse(
        await other.execute(
          {
            id: "wrong-scope",
            name: "tool_result_read",
            input: { resultRef: value.resultRef },
          },
          otherContext,
        ),
      ),
    ).toMatchObject({ error: "RESULT_REFERENCE_UNAVAILABLE" });
    await Promise.all([next.close(), other.close()]);
    const oldClient = f.client();
    f.enabled.delete("test.consumer");
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    await expect(oldClient.openExecutor(nextContext)).rejects.toThrow();
    f.enabled.add("test.consumer");
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    const fresh = await f.client().openExecutor(nextContext);
    try {
      expect(
        JSON.parse(
          await fresh.execute(
            {
              id: "old-generation-ref",
              name: "tool_result_read",
              input: { resultRef: value.resultRef },
            },
            nextContext,
          ),
        ),
      ).toMatchObject({ error: "RESULT_REFERENCE_UNAVAILABLE" });
    } finally {
      await fresh.close();
    }
  });
  it("purges persisted result files on conversation deletion and refuses later execution", async () => {
    const consumerId = "test.cleanup";
    const permission = {
      id: "yomni.agent-support.manage",
      title: "Manage agent support",
      description: "Deliver session cleanup",
      scope: "global" as const,
    };
    let cleanupHost: PluginContext | undefined;
    const f = await fixture(
      [
        {
          definition: definition(),
          execute: async () => ({ text: "x".repeat(5000) }),
        },
      ],
      {
        hookSources: [
          {
            manifest: {
              ...bare(consumerId),
              contributions: ["permissions"],
              permissions: [permission.id],
              declarations: { provides: { permissions: [permission] } },
              consumes: {
                cleanup: {
                  contract: "yomni.agent-support.cleanup-provider",
                  apiVersion: 1,
                  autoBind: true,
                  bindingMode: "dynamic",
                  optional: true,
                },
              },
            },
            load: async () => ({
              activate: async (host) => {
                cleanupHost = host;
                return { permissions: [permission] };
              },
            }),
          },
        ],
      },
    );
    f.startup.add(consumerId);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect(
      f.runtime
        .list()
        .filter((entry) => entry.manifest.id === consumerId)
        .map((entry) => [entry.state, entry.error]),
    ).toEqual([["active", undefined]]);
    await f.client().setApprovalMode("full");
    const context = f.context();
    const executor = await f.client().openExecutor(context);
    expect(
      JSON.parse(
        await executor.execute(
          { id: "capture", name: "read", input: { path: "file" } },
          context,
          900,
        ),
      ).resultRef,
    ).toBeTruthy();
    const directory = join(f.root, manager.id, "retained-results");
    expect(await readdir(directory)).toHaveLength(1);
    await executor.close();
    const cleanup = await cleanupHost!.selectService!(
      "cleanup",
      {
        provider: manager.id,
        service: manager.id + ".agent-support.cleanups",
      },
      context,
    );
    await cleanup.call(
      "deliver",
      {
        projectId: context.projectId,
        sessionId: context.sessionId,
        forgetDerivedData: false,
      },
      {
        projectId: context.projectId,
        sessionId: context.sessionId,
        signal: context.signal,
      },
    );
    expect(await readdir(directory)).toEqual([]);
    await expect(
      f.client().openExecutor({ ...context, runId: "later" }),
    ).rejects.toThrow(/deleted/i);
  });
  it("loads the built CJS owner and executes through the same public provider protocol", async () => {
    const f = await fixture(undefined, { builtOwner: true });
    await f.client().setApprovalMode("full");
    const context = f.context();
    const executor = await f.client().openExecutor(context);
    expect(
      JSON.parse(
        await executor.execute(
          { id: "built", name: "read", input: { path: "file" } },
          context,
        ),
      ),
    ).toEqual({ path: "file" });
    expect(
      executor.completedCall("session", "built")?.toolProvenance?.owner,
    ).toBe(providerId);
    await executor.close();
  });
  it("executes yomni.command through separately compiled CJS provider and manager packages with one real SDK binding", async () => {
    const parent = fileURLToPath(
      new URL("../../../artifacts/", import.meta.url),
    );
    await mkdir(parent, { recursive: true });
    const directory = await mkdtemp(join(parent, "tool-command-cjs-"));
    cleanups.unshift(async () => {
      const path = relative(parent, directory);
      if (!path.startsWith("tool-command-cjs-") || isAbsolute(path))
        throw new Error("Unsafe fixture cleanup");
      await rm(directory, { recursive: true, force: true });
    });
    const tools = [
      definition("read"),
      definition("bad_read"),
      definition("write", ["yomni.fs.write"]),
    ];
    await mkdir(join(directory, "src"));
    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({
        name: "tool-command-cjs",
        version: "1.0.0",
        type: "module",
        exports: "./dist/index.cjs",
        dependencies: { "@yomni/plugin-sdk": "0.1.0" },
        yomni: {
          id: providerId,
          apiVersion: 1,
          runtime: "node",
          manifest: "./yomni-manifest.json",
        },
      }),
    );
    await writeFile(
      join(directory, "yomni-manifest.json"),
      JSON.stringify({
        title: "CJS tools",
        permissions: ["yomni.fs.read", "yomni.fs.write"],
        tools,
        provides: {
          [`${providerId}.tools`]: {
            contract: "yomni.tools.provider",
            apiVersion: 1,
            transport: "reference",
          },
        },
        declarations: {
          consumes: {
            commands: ["read", "write"].map((id) => ({
              id: `test.commands.${id}`,
              reason: "Use declared command",
            })),
          },
        },
      }),
    );
    await writeFile(
      join(directory, "src/index.ts"),
      `
      import {yomni} from '@yomni/plugin-sdk';
      import {toolProviderContributions} from '@yomni/plugin-sdk/tool-provider';
      const definitions=${JSON.stringify(tools)};
      export async function activate(host) {
        return toolProviderContributions(host,{tools:definitions.map(definition=>({definition,
          execute:async input=>yomni.command.execute('test.commands.'+(definition.id==='read'?'read':'write'),input)
        }))});
      }
    `,
    );
    const { buildPlugin } = await import(
      "../../../packages/plugin-build/dist/build.mjs"
    );
    await buildPlugin(directory);
    const providerManifest = parsePluginPackage(
      JSON.parse(await readFile(join(directory, "package.json"), "utf8")),
      JSON.parse(
        await readFile(join(directory, "yomni-manifest.json"), "utf8"),
      ),
    ).manifest;
    const module = createRequire(import.meta.url)(
      join(directory, "dist/index.cjs"),
    ) as PluginModule;
    const read = vi.fn(async (_input, execution) => ({
      projectId: execution.context.projectId,
      sessionId: execution.context.sessionId,
      runId: execution.context.runId,
    }));
    const write = vi.fn(async () => ({ written: true }));
    const command = (
      id: string,
      permission: string,
      readOnly: boolean,
      run: PluginCommandContribution["run"],
    ): PluginCommandContribution => ({
      id: `test.commands.${id}`,
      title: id,
      requiredPermissions: [permission],
      readOnly,
      visibility: "public",
      inputSchema: { type: "object" },
      run,
    });
    const f = await fixture(
      tools.map((definition) => ({
        definition,
        execute: async () => "source callbacks must not run",
      })),
      {
        builtOwner: true,
        builtProvider: module,
        providerManifest,
        commands: [
          command("read", "yomni.fs.read", true, read),
          command("write", "yomni.fs.write", false, write),
        ],
      },
    );
    await f.client().setApprovalMode("full");
    const context = f.context();
    const executor = await f.client().openExecutor(context);
    expect(
      JSON.parse(
        await executor.execute(
          { id: "read", name: "read", input: { path: "file" } },
          context,
        ),
      ),
    ).toEqual({ projectId: "project", sessionId: "session", runId: "run" });
    expect(
      JSON.parse(
        await executor.execute(
          { id: "bad", name: "bad_read", input: { path: "file" } },
          context,
        ),
      ),
    ).toHaveProperty("error");
    expect(write).not.toHaveBeenCalled();
    expect(
      JSON.parse(
        await executor.execute(
          { id: "write", name: "write", input: { path: "file" } },
          context,
        ),
      ),
    ).toEqual({ written: true });
    const readonly = await f.hosts.get("test.consumer")!.withCallPolicy!(
      { readOnly: true },
      () => f.client().openExecutor(context),
    );
    expect(
      JSON.parse(
        await readonly.execute(
          { id: "denied", name: "write", input: { path: "file" } },
          context,
        ),
      ),
    ).toHaveProperty("error");
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    await executor.close();
    await readonly.close();
  }, 30000);
  it("routes actual SDK tool callbacks through the standard command dispatcher and retains per-tool and read-only policy", async () => {
    const read = vi.fn(async (_input, execution) => ({
      projectId: execution.context.projectId,
      sessionId: execution.context.sessionId,
      runId: execution.context.runId,
    }));
    const write = vi.fn(async () => ({ written: true }));
    const command = (
      name: string,
      permission: string,
      readOnly: boolean,
      run: PluginCommandContribution["run"],
    ): PluginCommandContribution => ({
      id: `test.commands.${name}`,
      title: name,
      requiredPermissions: [permission],
      readOnly,
      visibility: "public",
      inputSchema: { type: "object" },
      run,
    });
    const f = await fixture(
      [
        {
          definition: definition(),
          execute: async (input) =>
            yomni.command.execute("test.commands.read", input),
        },
        {
          definition: definition("bad_read"),
          execute: async (input) =>
            yomni.command.execute("test.commands.write", input),
        },
        {
          definition: definition("write", ["yomni.fs.write"]),
          execute: async (input) =>
            yomni.command.execute("test.commands.write", input),
        },
      ],
      {
        commands: [
          command("read", "yomni.fs.read", true, read),
          command("write", "yomni.fs.write", false, write),
        ],
      },
    );
    await f.client().setApprovalMode("full");
    const context = f.context();
    const executor = await f.client().openExecutor(context);
    expect(
      JSON.parse(
        await executor.execute(
          { id: "read", name: "read", input: { path: "file" } },
          context,
        ),
      ),
    ).toEqual({ projectId: "project", sessionId: "session", runId: "run" });
    expect(
      JSON.parse(
        await executor.execute(
          { id: "bad", name: "bad_read", input: { path: "file" } },
          context,
        ),
      ),
    ).toHaveProperty("error");
    expect(write).not.toHaveBeenCalled();
    expect(
      JSON.parse(
        await executor.execute(
          { id: "write", name: "write", input: { path: "file" } },
          context,
        ),
      ),
    ).toEqual({ written: true });
    const readonly = await f.hosts.get("test.consumer")!.withCallPolicy!(
      { readOnly: true },
      () => f.client().openExecutor(context),
    );
    expect(readonly.catalog().map((tool) => tool.id)).not.toContain("write");
    expect(
      JSON.parse(
        await readonly.execute(
          { id: "blocked", name: "write", input: { path: "file" } },
          context,
        ),
      ),
    ).toHaveProperty("error");
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    await executor.close();
    await readonly.close();
  });
  it("discovers an ordinary dynamic provider only on query and rejects an approval prepared for an obsolete catalog revision", async () => {
    const execute = vi.fn(async () => "first");
    const dispose = vi.fn();
    let current: readonly ToolContribution[] = [
      {
        definition: definition("remote"),
        prepare: async (input) => ({ input, preview: {}, dispose }),
        execute,
      },
    ];
    const f = await fixture([], { dynamic: () => current });
    expect(f.loaded).not.toHaveBeenCalled();
    expect(
      (await f.client().settings()).tools.map((tool) => tool.definition.id),
    ).toEqual(["remote"]);
    expect(f.loaded).toHaveBeenCalledTimes(1);
    const context = f.context(),
      executor = await f.client().openExecutor(context);
    const running = executor.execute(
      { id: "old", name: "remote", input: { path: "file" } },
      context,
    );
    await vi.waitFor(async () =>
      expect((await f.client().approvals()).pending).toHaveLength(1),
    );
    current = [
      {
        definition: {
          ...definition("remote"),
          description: "Changed definition",
        },
        execute: async () => "second",
      },
    ];
    await f
      .client()
      .resolveApproval((await f.client().approvals()).pending[0]!.id, true);
    expect(JSON.parse(await running)).toHaveProperty("error");
    expect(execute).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
    expect(
      executor.catalog().find((tool) => tool.id === "remote")?.description,
    ).toBe("Changed definition");
    await f.client().setApprovalMode("full");
    expect(
      JSON.parse(
        await executor.execute(
          { id: "new", name: "remote", input: { path: "file" } },
          context,
        ),
      ),
    ).toBe("second");
    await executor.close();
  });
  it("deduplicates concurrent provider activation and reloads preferences after a real owner restart", async () => {
    const f = await fixture();
    await f.client().setApprovalMode("full");
    await f.client().setLoadingMode("read", "resident", "scope");
    const context = f.context(),
      executor = await f.client().openExecutor(context, { scopeKey: "scope" });
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        executor.execute(
          { id: `call-${index}`, name: "read", input: { path: "file" } },
          context,
        ),
      ),
    );
    expect(f.loaded).toHaveBeenCalledTimes(1);
    await executor.close();
    f.enabled.delete(manager.id);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    f.enabled.add(manager.id);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect((await f.client().settings("scope")).tools[0]?.loadingMode).toBe(
      "resident",
    );
    expect((await f.client().approvals()).mode).toBe("full");
  });
  it("serves external action approvals without callback injection and cancels them with the original run", async () => {
    const f = await fixture();
    await f.client().setApprovalMode("smart");
    const controller = new AbortController(),
      context = f.context(controller);
    const pending = f
      .client()
      .requestApproval(
        { id: "external", name: "cli.action", input: { action: "write" } },
        context,
        { title: "Write a file", scopeKey: "scope" },
      )
      .catch((error) => error);
    await vi.waitFor(async () =>
      expect((await f.client().approvals()).pending).toHaveLength(1),
    );
    expect((await f.client().approvals()).pending[0]).toMatchObject({
      title: "Write a file",
      scopeKey: "scope",
    });
    controller.abort();
    expect(await pending).toBeInstanceOf(Error);
    await vi.waitFor(async () =>
      expect((await f.client().approvals()).pending).toHaveLength(0),
    );
    await f.client().setApprovalMode("full");
    expect(
      await f
        .client()
        .requestApproval(
          { id: "external-2", name: "cli.action", input: {} },
          f.context(),
        ),
    ).toBe(true);
    expect(await f.client().approvalMode()).toBe("full");
  });
  it("uses the bound conversation mode for native and built-in action approvals", async () => {
    const service = "test.approval-workflow.query";
    const f = await fixture(undefined, {
      hookSources: [
        {
          manifest: {
            ...bare("test.approval-workflow"),
            provides: { [service]: CONVERSATION_WORKFLOW_QUERY },
            contributions: ["services"],
          },
          load: async () => ({
            activate: async () => ({
              services: {
                [service]: {
                  ...CONVERSATION_WORKFLOW_QUERY,
                  methods: {
                    get: {
                      call: (input, context) => {
                        expect(input).toEqual({ args: [context.sessionId] });
                        return {
                          projectId: context.projectId,
                          ...(context.sessionId === "session"
                            ? {
                                run: {
                                  runId: "run",
                                  status: "running",
                                  launchApproval: { profileId: "managed-profile", mode: "ask" },
                                },
                              }
                            : {}),
                        };
                      },
                    },
                  },
                },
              },
            }),
          }),
        },
      ],
    });
    const tools = f.client();
    const context = f.context();
    const scoped = tools.withScope({
      projectId: context.projectId!,
      sessionId: context.sessionId,
    });
    const run = { runId: context.runId, profileId: "managed-profile" };
    await tools.setApprovalMode("full");
    await expect(scoped.approvalMode(run)).resolves.toBe("ask");
    await expect(scoped.approvalMode({ ...run, profileId: "other-profile" })).resolves.toBe("full");
    await expect(scoped.approvalMode({ ...run, runId: "old-run" })).resolves.toBe("full");
    const external = tools.requestApproval(
      { id: "external", name: "native.write", input: {} },
      context,
      { profileId: run.profileId },
    );
    await vi.waitFor(async () =>
      expect((await scoped.approvals()).pending).toHaveLength(1),
    );
    await tools.resolveApproval((await scoped.approvals()).pending[0]!.id, false);
    await expect(external).resolves.toBe(false);

    const executor = await tools.openExecutor(context);
    const builtIn = executor.execute(
      { id: "read", name: "read", input: { path: "file" } },
      context,
    );
    await vi.waitFor(async () =>
      expect((await scoped.approvals()).pending).toHaveLength(1),
    );
    await tools.resolveApproval((await scoped.approvals()).pending[0]!.id, true);
    await expect(builtIn).resolves.toBe('{"path":"file"}');
    await executor.close();
    await expect(
      tools.withScope({ projectId: context.projectId!, sessionId: "other" }).approvalMode(run),
    ).resolves.toBe("full");
  });
  it("withdraws conflicting tool names without choosing a provider by discovery order", async () => {
    const f = await fixture();
    const second = "example.second";
    const loaded = vi.fn();
    f.enabled.add(second);
    f.runtime.add({
      manifest: {
        ...bare(second),
        permissions: ["yomni.fs.read"],
        tools: [definition()],
        provides: {
          "example.second.tools": {
            contract: "yomni.tools.provider",
            apiVersion: 1,
            transport: "reference",
          },
        },
      },
      load: async () => {
        loaded();
        return {
          activate: async (host) => ({
            services: {
              "example.second.tools": createToolProvider(host, [
                { definition: definition(), execute: async () => "second" },
              ]),
            },
          }),
        };
      },
    });
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect((await f.client().settings()).tools).toEqual([]);
    expect((await f.client().settings()).issues).toHaveLength(2);
    expect(loaded).not.toHaveBeenCalled();
    expect(f.loaded).not.toHaveBeenCalled();
    f.enabled.delete(second);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect(
      (await f.client().settings()).tools.map((tool) => tool.definition.id),
    ).toEqual(["read"]);
  });
  it("discovers metadata without loading code, demands once and returns provenance through the SDK projection", async () => {
    const execute = vi.fn(async (input: unknown) => input);
    const f = await fixture([{ definition: definition(), execute }]);
    const context = f.context();
    const executor = await f.client().openExecutor(context);
    expect(f.loaded).not.toHaveBeenCalled();
    expect(executor.catalog()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "read" })]),
    );
    expect(executor.ownsTool(providerId, "read", context)).toBe(true);
    expect(executor.title("read")).toBe("Title read");
    await f.client().setApprovalMode("full");
    expect(
      JSON.parse(
        await executor.execute(
          { id: "call", name: "read", input: { path: "file" } },
          context,
        ),
      ),
    ).toEqual({ path: "file" });
    expect(f.loaded).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(executor.completedCall("session", "call")?.toolProvenance).toEqual({
      owner: providerId,
      tool: "read",
      version: "1.0.0",
    });
    expect(executor.activeCall("session", "call")).toBeUndefined();
    await executor.close();
  });
  it("owns pending approvals and persistent opaque preferences; honors explicitly saved rules in ask mode", async () => {
    const f = await fixture();
    const context = f.context();
    const executor = await f
      .client()
      .openExecutor(context, { scopeKey: "opaque-scope" });
    const executing = executor.execute(
      { id: "one", name: "read", input: { path: "file" } },
      context,
    );
    await vi.waitFor(async () =>
      expect((await f.client().approvals()).pending).toHaveLength(1),
    );
    const pending = (await f.client().approvals()).pending[0]!;
    expect(pending.scopeKey).toBe("opaque-scope");
    expect(
      executor.ownsActiveCall(providerId, { ...context, toolCallId: "one" }),
    ).toBe(true);
    await f.client().resolveApproval(pending.id, true, true);
    await executing;
    expect((await f.client().approvals()).remembered).toHaveLength(1);
    const again = executor.execute(
      { id: "two", name: "read", input: { path: "file" } },
      context,
    );
    await again;
    const snapshot = await f.client().approvals();
    expect(snapshot.pending).toHaveLength(0);
    await f.client().revokeApproval(snapshot.remembered[0]!.id);
    const afterRevoke = executor.execute(
      { id: "three", name: "read", input: { path: "file" } },
      context,
    );
    await vi.waitFor(async () =>
      expect((await f.client().approvals()).pending).toHaveLength(1),
    );
    await f.client().resolveApproval((await f.client().approvals()).pending[0]!.id, false);
    expect(JSON.parse(await afterRevoke)).toMatchObject({ reason: "user_rejected" });
    await f.client().setLoadingMode("read", "off", "opaque-scope");
    expect((await f.client().settings("opaque-scope")).disabledTools).toEqual([
      "read",
    ]);
    const disk = JSON.parse(
      await readFile(join(f.root, manager.id, "tools.json"), "utf8"),
    );
    expect(disk.scopes["opaque-scope"].tools.read).toBe("off");
    await executor.close();
  });
  it("never widens the read-only client and pins execution ownership to caller activation and original lifetime", async () => {
    const f = await fixture();
    const controller = new AbortController();
    const context = f.context(controller);
    const executor = await f.client().openExecutor(context);
    await expect(
      f.client("test.readonly").openExecutor(context),
    ).rejects.toThrow("declared service alias");
    const raw = f.handles.get("test.consumer")!.execution!;
    const id = (
      (await raw.call(
        "open",
        {
          context: {
            projectId: "project",
            sessionId: "session",
            runId: "other",
          },
          lifetime: new AbortController().signal,
        },
        { projectId: "project", sessionId: "session" },
      )) as { id: string }
    ).id;
    await expect(
      f.handles
        .get("test.other")!
        .execution!.call(
          "execute",
          { id, call: { id: "x", name: "read", input: { path: "file" } } },
          { projectId: "project", sessionId: "session" },
        ),
    ).rejects.toThrow("unavailable");
    controller.abort();
    await expect(
      executor.execute(
        { id: "x", name: "read", input: { path: "file" } },
        context,
      ),
    ).rejects.toThrow();
    f.enabled.delete("test.consumer");
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    await expect(
      raw.call(
        "execute",
        { id, call: { id: "x", name: "read", input: { path: "file" } } },
        { projectId: "project", sessionId: "session" },
      ),
    ).rejects.toThrow();
  });
  it("restricts each run's catalog and executes no disabled or invalid tool", async () => {
    const read = vi.fn(async () => "read"),
      write = vi.fn(async () => "write");
    const f = await fixture([
      { definition: definition(), execute: read },
      { definition: definition("write", ["yomni.fs.write"]), execute: write },
    ]);
    await f.client().setApprovalMode("full");
    const context = f.context();
    const executor = await f
      .client()
      .openExecutor(context, { allowedToolIds: ["read"] });
    expect(executor.catalog().map((tool) => tool.id)).not.toContain("write");
    expect(
      JSON.parse(
        await executor.execute(
          { id: "x", name: "write", input: { path: "file" } },
          context,
        ),
      ),
    ).toHaveProperty("error");
    expect(
      JSON.parse(
        await executor.execute({ id: "y", name: "read", input: {} }, context),
      ),
    ).toHaveProperty("error");
    expect(write).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(f.loaded).not.toHaveBeenCalled();
    await executor.close();
  });
  it("revokes old provider generations, restores placeholders and verifies retained results asynchronously", async () => {
    let readable = true;
    const verify = vi.fn(() => readable);
    const f = await fixture([
      {
        definition: definition(),
        execute: async () => ({ text: "x".repeat(5000) }),
        isResultAvailable: verify,
      },
    ]);
    await f.client().setApprovalMode("full");
    const context = f.context();
    const executor = await f.client().openExecutor(context);
    const result = JSON.parse(
      await executor.execute(
        { id: "one", name: "read", input: { path: "file" } },
        context,
        900,
      ),
    );
    expect(result.resultRef).toBeTypeOf("string");
    readable = false;
    expect(
      JSON.parse(
        await executor.execute(
          {
            id: "two",
            name: "tool_result_read",
            input: { resultRef: result.resultRef },
          },
          context,
        ),
      ),
    ).toMatchObject({ error: "RESULT_REFERENCE_UNAVAILABLE" });
    expect(verify).toHaveBeenCalled();
    f.enabled.delete(providerId);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect(
      JSON.parse(
        await executor.execute(
          { id: "three", name: "read", input: { path: "file" } },
          context,
        ),
      ),
    ).toHaveProperty("error");
    f.enabled.add(providerId);
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    readable = true;
    await executor.execute(
      { id: "four", name: "read", input: { path: "file" } },
      context,
    );
    expect(f.loaded).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(
        await executor.execute(
          {
            id: "five",
            name: "tool_result_read",
            input: { resultRef: result.resultRef },
          },
          context,
        ),
      ),
    ).toMatchObject({ error: "RESULT_REFERENCE_UNAVAILABLE" });
    await executor.close();
  });
  it("propagates progress and cancellation, waits real provider settlement and disposes preparations once", async () => {
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const dispose = vi.fn();
    let running = false;
    const f = await fixture([
      {
        definition: definition(),
        prepare: async (input) => ({ input, preview: {}, dispose }),
        execute: async (_input, context) => {
          running = true;
          await context.reportProgress?.("working");
          await waiting;
          return "done";
        },
      },
    ]);
    await f.client().setApprovalMode("full");
    const controller = new AbortController();
    const progress = vi.fn(async () => {});
    const context = { ...f.context(controller), reportProgress: progress };
    const executor = await f.client().openExecutor(context);
    const executing = executor
      .execute({ id: "one", name: "read", input: { path: "file" } }, context)
      .catch((error) => error);
    await vi.waitFor(() => expect(running).toBe(true));
    await vi.waitFor(() => expect(progress).toHaveBeenCalledWith("working"));
    controller.abort();
    expect(await executing).toBeInstanceOf(Error);
    expect(dispose).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });
});
