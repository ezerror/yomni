import { describe, expect, it, vi } from "vitest";
import {
  PluginRuntime as HostPluginRuntime,
  type PluginSource,
} from "@anypal/plugin-host";
import { AgentPluginRuntime as PluginRuntime } from "@anypal/agent-host";
import { ToolExecutor, ToolRegistry } from "@anypal/agent-host";
import type {
  PluginManifest,
  PluginModule,
  PluginUiContribution,
  ServiceCallContext,
  ServiceHandle,
  ToolContribution,
} from "@anypal/contracts";

const tool: ToolContribution = {
  definition: {
    id: "example_echo",
    title: "Echo",
    description: "Echo",
    inputSchema: { type: "object" },
    requiredPermissions: [],
  },
  execute: async (input) => input,
};
const source = (
  id: string,
  module: PluginModule,
  tools: PluginManifest["tools"] = [],
  declarations: PluginManifest["declarations"] = {},
): PluginSource => ({
  manifest: {
    declarations,
    apiVersion: 1,
    id,
    name: id,
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
    extensions: ["pal.conversation.header"],
    contributions: ["services", "translations"],
    tools,
  },
  load: async () => module,
});
const headerSource = (
  id: string,
  render: PluginUiContribution["render"],
): PluginSource => {
  const uiId = `${id}.card`;
  const plugin = source(
    id,
    {
      activate: async () => ({
        ui: [
          {
            id: uiId,
            slot: "pal.conversation.header",
            hostRenderer: "card",
            requiredPermissions: [],
            render,
          },
        ],
      }),
    },
    [],
    { provides: { ui: [{ id: uiId, slot: "pal.conversation.header" }] } },
  );
  return {
    ...plugin,
    manifest: {
      ...plugin.manifest,
      hostRenderers: { card: { root: "ui", entry: "card.js" } },
    },
    readFrontend: async () => ({
      mime: "text/javascript",
      body: new TextEncoder().encode(
        "export default function Card() { return null; }",
      ),
    }),
  };
};
const context = {
  projectId: "one",
  sessionId: "s",
  runId: "r",
  signal: new AbortController().signal,
};
it("uses machine enablement for global plugins and revokes them globally", async () => {
  let enabled = true;
  const runtime = new HostPluginRuntime(
    [],
    (_id, projectId) => enabled && !projectId,
    async () => "storage",
  );
  const plugin = source("example.global", { activate: async () => ({}) });
  runtime.add({
    ...plugin,
    manifest: { ...plugin.manifest, activationScope: "global" },
  });
  try {
    await runtime.reconcile(new Set(["example.global"]));
    expect(runtime.available("example.global", "one")).toBe(true);
    expect(runtime.available("example.global", "two")).toBe(true);
    enabled = false;
    await runtime.reconcile(new Set());
    expect(runtime.available("example.global", "one")).toBe(false);
  } finally {
    await runtime.close();
  }
});
it("continues plugin cleanup when one extension disposer fails", async () => {
  const cleanup: string[] = [];
  const runtime = new HostPluginRuntime(
    [
      {
        activate(entry) {
          entry.disposers.push(() => cleanup.push("first"));
          entry.disposers.push(() => {
            throw new Error("cleanup failed");
          });
          entry.disposers.push(() => cleanup.push("last"));
        },
      },
    ],
    () => true,
    async () => "storage",
  );
  runtime.add(
    source("example.cleanup", {
      activate: async () => ({}),
      deactivate: async () => {
        cleanup.push("deactivate");
      },
    }),
  );
  await runtime.reconcile(new Set(["example.cleanup"]));
  await runtime.reconcile(new Set());
  expect(cleanup).toEqual(["last", "first", "deactivate"]);
  expect(runtime.list()[0]).toMatchObject({
    state: "error",
    error: "Error: cleanup failed",
  });
});
it("rolls back extension registrations when adding a plugin fails", () => {
  const registered = new Set<string>();
  const removed: string[] = [];
  const runtime = new HostPluginRuntime(
    [
      {
        add(entry) {
          registered.add(entry.source.manifest.id);
        },
        remove(id) {
          registered.delete(id);
          removed.push(id);
        },
      },
      {
        add() {
          throw new Error("adapter unavailable");
        },
      },
    ],
    () => true,
    async () => "storage",
  );
  const candidate = source("example.add-rollback", {
    activate: async () => ({}),
  });
  expect(() => runtime.add(candidate)).toThrow("adapter unavailable");
  expect(runtime.list()).toEqual([]);
  expect(registered.size).toBe(0);
  expect(removed).toEqual(["example.add-rollback"]);
});
it("retries only failed extension removals without abandoning the runtime entry", async () => {
  const removed: string[] = [];
  let fail = true;
  const runtime = new HostPluginRuntime(
    [
      {
        remove() {
          removed.push("first");
        },
      },
      {
        remove() {
          removed.push("second");
          if (fail) throw new Error("adapter cleanup unavailable");
        },
      },
      {
        remove() {
          removed.push("third");
        },
      },
    ],
    () => true,
    async () => "storage",
  );
  runtime.add(source("example.remove-retry", { activate: async () => ({}) }));
  await runtime.reconcile(new Set(["example.remove-retry"]));
  await expect(runtime.remove("example.remove-retry")).rejects.toThrow(
    "adapter cleanup unavailable",
  );
  expect(removed).toEqual(["first", "second", "third"]);
  expect(runtime.list()[0]).toMatchObject({ state: "error" });
  fail = false;
  await runtime.remove("example.remove-retry");
  expect(removed).toEqual(["first", "second", "third", "second"]);
  expect(runtime.list()).toEqual([]);
});

it("rejects overlapping plugin context capabilities instead of silently overriding them", async () => {
  const activate = vi.fn(async () => ({}));
  const runtime = new HostPluginRuntime(
    [
      {
        context: () => ({
          promptDocuments: {
            inspect: vi.fn(async () => {
              throw new Error("unused");
            }),
          },
        }),
      },
      {
        context: () => ({
          promptDocuments: {
            inspect: vi.fn(async () => {
              throw new Error("unused");
            }),
          },
        }),
      },
    ],
    () => true,
    async () => "storage",
  );
  runtime.add(source("example.context-collision", { activate }));
  await runtime.reconcile(new Set(["example.context-collision"]));
  expect(activate).not.toHaveBeenCalled();
  expect(runtime.list()[0]).toMatchObject({
    state: "error",
    error: expect.stringContaining("capability collision: promptDocuments"),
  });
});

it("rejects extensions that try to supply host-owned context fields", async () => {
  const activate = vi.fn(async () => ({}));
  const runtime = new HostPluginRuntime(
    [{ context: () => ({ signal: new AbortController().signal }) }],
    () => true,
    async () => "storage",
  );
  runtime.add(source("example.reserved-context", { activate }));
  await runtime.reconcile(new Set(["example.reserved-context"]));
  expect(activate).not.toHaveBeenCalled();
  expect(runtime.list()[0]).toMatchObject({
    state: "error",
    error: expect.stringContaining("capability collision: signal"),
  });
});

it("requires one owner for each plugin contribution key", () => {
  expect(
    () =>
      new HostPluginRuntime(
        [{ contributionKeys: ["custom"] }, { contributionKeys: ["custom"] }],
        () => true,
        async () => "storage",
      ),
  ).toThrow("Plugin contribution ownership collision: custom");
  expect(
    () =>
      new HostPluginRuntime(
        [{ contributionKeys: ["services"] }],
        () => true,
        async () => "storage",
      ),
  ).toThrow("Plugin contribution ownership collision: services");
});
it("does not let UI context adapters replace host fields or one another", async () => {
  const render = vi.fn(async () => ({ title: "Safe", children: [] }));
  const runtime = new HostPluginRuntime(
    [{ contextData: () => ({ signal: new AbortController().signal }) }],
    () => true,
    async () => "storage",
  );
  runtime.add(headerSource("example.ui-context", render));
  await runtime.reconcile(new Set(["example.ui-context"]));
  expect(runtime.list()).toMatchObject([{ state: "active" }]);
  await expect(
    runtime.ui.request(
      { id: "example.ui-context.card", sessionId: "s", locale: "en" },
      context,
    ),
  ).rejects.toThrow("Plugin UI context capability collision: signal");
  expect(render).not.toHaveBeenCalled();
  await runtime.close();

  const overlapping = new HostPluginRuntime(
    [
      { contextData: () => ({ toolVersions: {} }) },
      { contextData: () => ({ toolVersions: {} }) },
    ],
    () => true,
    async () => "storage",
  );
  overlapping.add(headerSource("example.ui-overlap", render));
  await overlapping.reconcile(new Set(["example.ui-overlap"]));
  expect(overlapping.list()).toMatchObject([{ state: "active" }]);
  await expect(
    overlapping.ui.request(
      { id: "example.ui-overlap.card", sessionId: "s", locale: "en" },
      context,
    ),
  ).rejects.toThrow("Plugin UI context capability collision: toolVersions");
  await overlapping.close();
});
it("revokes long-lived project resources on scope disable and renews them on re-enable", async () => {
  let enabled = true;
  let scopeSignal: NonNullable<
    import("@anypal/contracts").PluginContext["scopeSignal"]
  >;
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    (_id, project) => project !== "p" || enabled,
    async () => "storage",
  );
  runtime.add(
    source("example.scoped", {
      activate: async (host) => {
        scopeSignal = host.scopeSignal!;
      },
    }),
  );
  await runtime.reconcile(new Set(["example.scoped"]));
  const first = scopeSignal!("p"),
    other = scopeSignal!("other");
  expect(first.aborted).toBe(false);
  enabled = false;
  await runtime.reconcile(new Set(["example.scoped"]));
  expect(first.aborted).toBe(true);
  expect(other.aborted).toBe(false);
  expect(() => scopeSignal!("p")).toThrow("DISABLED");
  enabled = true;
  await runtime.reconcile(new Set(["example.scoped"]));
  const next = scopeSignal!("p");
  expect(next).not.toBe(first);
  expect(next.aborted).toBe(false);
  await runtime.close();
  expect(next.aborted).toBe(true);
  expect(other.aborted).toBe(true);
});
/** Same as `source`, with manifest overrides for the service channel tests. */
const plugin = (
  id: string,
  module: PluginModule,
  manifest: Partial<PluginManifest> = {},
): PluginSource => {
  const base = source(id, module);
  return {
    ...base,
    manifest: {
      ...base.manifest,
      ...(id === "example.provider"
        ? {
            provides: {
              "example.provider.recall": {
                contract: "example.recall",
                apiVersion: 1,
              },
            },
          }
        : {}),
      ...manifest,
    },
  };
};
const service = (
  apiVersion: number,
  requiredPermissions: PluginManifest["permissions"] = [],
  call: (
    input: unknown,
    context: ServiceCallContext,
  ) => Promise<unknown> = async (input) => input,
) => ({
  contract: "example.recall",
  apiVersion,
  methods: {
    run: {
      ...(requiredPermissions.length ? { requiredPermissions } : {}),
      call,
    },
  },
});
describe("PluginRuntime", () => {
  it("rejects tools whose activated definitions differ from the manifest", async () => {
    const registry = new ToolRegistry();
    const runtime = new PluginRuntime(
      registry,
      () => true,
      async () => "storage",
    );
    runtime.add(
      source(
        "example.changed",
        {
          activate: async () => ({
            tools: [
              {
                ...tool,
                definition: { ...tool.definition, description: "Changed" },
              },
            ],
          }),
        },
        [tool.definition],
      ),
    );
    runtime.add(
      source("example.hidden", { activate: async () => ({ tools: [tool] }) }),
    );
    await runtime.reconcile(new Set(["example.changed", "example.hidden"]));
    expect(
      runtime.list().find((entry) => entry.manifest.id === "example.changed")
        ?.error,
    ).toContain("differ from manifest");
    expect(
      runtime.list().find((entry) => entry.manifest.id === "example.hidden")
        ?.error,
    ).toContain("Undeclared contribution: tools");
    expect(registry.entries()).toHaveLength(0);
  });
  it("loads lazily, applies project scope, and disposes tools and translations", async () => {
    const registry = new ToolRegistry();
    const dispose = vi.fn(async () => {});
    const load = vi.fn(async () => ({
      activate: async () => ({
        tools: [tool],
        translations: [
          { namespace: "example.echo", resources: { en: { title: "Echo" } } },
        ],
      }),
      deactivate: dispose,
    }));
    const runtime = new PluginRuntime(
      registry,
      (_id, project) => project === "one",
      async () => "storage",
    );
    runtime.add({
      ...source("example.echo", { activate: async () => {} }, [
        tool.definition,
      ]),
      load,
    });
    expect(load).not.toHaveBeenCalled();
    await runtime.reconcile(new Set(["example.echo"]));
    const executor = new ToolExecutor(registry, async () => true);
    expect(executor.definitions(context)).toHaveLength(1);
    expect(executor.definitions({ ...context, projectId: "two" })).toHaveLength(
      0,
    );
    expect(runtime.translations.list()).toHaveLength(1);
    await runtime.reconcile(new Set());
    expect(registry.entries()).toHaveLength(0);
    expect(runtime.translations.list()).toHaveLength(0);
    expect(dispose).toHaveBeenCalledOnce();
  });
  it("rolls back partial registration and rejects undeclared permissions", async () => {
    const registry = new ToolRegistry();
    const runtime = new PluginRuntime(
      registry,
      () => true,
      async () => "storage",
    );
    runtime.add(
      source("example.duplicate", {
        activate: async () => ({ tools: [tool, tool] }),
      }),
    );
    await runtime.reconcile(new Set(["example.duplicate"]));
    expect(runtime.list()[0]?.state).toBe("error");
    expect(registry.entries()).toHaveLength(0);
    runtime.add(
      source("example.permission", {
        activate: async () => ({
          tools: [
            {
              ...tool,
              definition: {
                ...tool.definition,
                requiredPermissions: ["pal.process.spawn"],
              },
            },
          ],
        }),
      }),
    );
    await runtime.reconcile(new Set(["example.permission"]));
    expect(
      runtime.list().find((item) => item.manifest.id === "example.permission")
        ?.error,
    ).toContain("Undeclared");
    expect(registry.entries()).toHaveLength(0);
  });
  it("handles missing, version-mismatched and cyclic dependencies", async () => {
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "storage",
    );
    const a = source("example.a", { activate: async () => {} });
    runtime.add({
      ...a,
      manifest: {
        ...a.manifest,
        dependencies: [{ id: "example.b", version: "2.0.0" }],
      },
    });
    await runtime.reconcile(new Set(["example.a"]));
    expect(runtime.list()[0]?.error).toContain("dependency");
    const b = source("example.b", { activate: async () => {} });
    runtime.add({
      ...b,
      manifest: {
        ...b.manifest,
        dependencies: [{ id: "example.a", version: "1.0.0" }],
      },
    });
    await runtime.reconcile(new Set(["example.a", "example.b"]));
    expect(runtime.list().every((item) => item.state === "error")).toBe(true);
  });
  it("revokes a project while approval is pending and cancels in-flight work", async () => {
    let enabled = true;
    const registry = new ToolRegistry();
    const runtime = new PluginRuntime(
      registry,
      () => enabled,
      async () => "storage",
    );
    runtime.add(
      source(
        "example.echo",
        {
          activate: async () => ({
            tools: [{ ...tool, execute: async () => new Promise(() => {}) }],
          }),
        },
        [tool.definition],
      ),
    );
    await runtime.reconcile(new Set(["example.echo"]));
    const executor = new ToolExecutor(registry, async () => true);
    const running = executor.execute(
      { id: "call", name: tool.definition.id, input: {} },
      context,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    enabled = false;
    await runtime.reconcile(new Set(["example.echo"]));
    expect(await running).toContain("PLUGIN_DISABLED");
    enabled = true;
    const pending = new ToolExecutor(registry, async () => {
      enabled = false;
      return true;
    });
    expect(
      await pending.execute(
        { id: "call", name: tool.definition.id, input: {} },
        context,
      ),
    ).toContain("TOOL_CHANGED");
    await runtime.close();
  });
  it("injects a declared service and reports the caller to the provider", async () => {
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "storage",
    );
    const callers: string[] = [];
    runtime.add(
      plugin("example.provider", {
        activate: async () => ({
          services: {
            "example.provider.recall": service(1, [], async (input, call) => {
              callers.push(call.caller);
              return { echoed: input, depth: call.depth };
            }),
          },
        }),
      }),
    );
    let handles: Readonly<Record<string, ServiceHandle>> | undefined;
    runtime.add(
      plugin(
        "example.consumer",
        {
          activate: async (context) => {
            handles = context.services;
          },
        },
        {
          dependencies: [{ id: "example.provider", version: "1.0.0" }],
          consumes: { recall: { contract: "example.recall", apiVersion: 1 } },
        },
      ),
    );
    await runtime.reconcile(new Set(["example.provider", "example.consumer"]), {
      "example.consumer": {
        recall: {
          provider: "example.provider",
          service: "example.provider.recall",
        },
      },
    });
    expect(runtime.list().every((item) => item.state === "active")).toBe(true);
    await expect(handles!.recall!.call("run", { q: 1 })).resolves.toEqual({
      echoed: { q: 1 },
      depth: 1,
    });
    expect(callers).toEqual(["example.consumer"]);
    await runtime.close();
  });
  it("fails activation readably for an unsatisfied required service", async () => {
    const error = async (
      consumerManifest: Partial<PluginManifest>,
      provider: PluginModule,
    ) => {
      const scoped = new PluginRuntime(
        new ToolRegistry(),
        () => true,
        async () => "storage",
      );
      scoped.add(plugin("example.provider", provider));
      scoped.add(
        plugin(
          "example.consumer",
          { activate: async () => {} },
          {
            dependencies: [{ id: "example.provider", version: "1.0.0" }],
            consumes: { recall: { contract: "example.recall", apiVersion: 1 } },
            ...consumerManifest,
          },
        ),
      );
      await scoped.reconcile(
        new Set(["example.provider", "example.consumer"]),
        {
          "example.consumer": {
            recall: {
              provider: "example.provider",
              service: "example.provider.recall",
            },
          },
        },
      );
      const item = scoped
        .list()
        .find((entry) => entry.manifest.id === "example.consumer");
      await scoped.close();
      return item?.error;
    };
    expect(await error({}, { activate: async () => ({}) })).toContain(
      "Missing advertised service",
    );
    expect(
      await error(
        {},
        {
          activate: async () => ({
            services: { "example.provider.recall": service(2) },
          }),
        },
      ),
    ).toContain("Service contribution differs from manifest");
    expect(
      await error(
        { permissions: ["pal.process.spawn"] },
        {
          activate: async () => ({
            services: {
              "example.provider.recall": service(1, ["pal.process.spawn"]),
            },
          }),
        },
      ),
    ).toContain("Undeclared service permission");
  });
  it("keeps an optional service silent when it cannot be satisfied", async () => {
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "storage",
    );
    let handles: Readonly<Record<string, ServiceHandle>> | undefined = {
      placeholder: {
        apiVersion: 0,
        call: async () => undefined,
        stream: async function* () {},
        subscribe: async function* () {},
      },
    };
    runtime.add(
      plugin(
        "example.consumer",
        {
          activate: async (context) => {
            handles = context.services;
          },
        },
        {
          consumes: {
            absent: {
              contract: "example.absent",
              apiVersion: 1,
              optional: true,
            },
          },
        },
      ),
    );
    await runtime.reconcile(new Set(["example.consumer"]));
    expect(runtime.list()[0]?.state).toBe("active");
    expect(handles).toBeUndefined();
    await runtime.close();
  });
  it("fails a call readably once an optional service's provider stops", async () => {
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "storage",
    );
    runtime.add(
      plugin("example.provider", {
        activate: async () => ({
          services: { "example.provider.recall": service(1) },
        }),
      }),
    );
    let handles: Readonly<Record<string, ServiceHandle>> | undefined;
    runtime.add(
      plugin(
        "example.consumer",
        {
          activate: async (context) => {
            handles = context.services;
          },
        },
        {
          consumes: {
            recall: {
              contract: "example.recall",
              apiVersion: 1,
              optional: true,
            },
          },
        },
      ),
    );
    await runtime.reconcile(new Set(["example.provider", "example.consumer"]), {
      "example.consumer": {
        recall: {
          provider: "example.provider",
          service: "example.provider.recall",
        },
      },
    });
    // "example.consumer" sorts before "example.provider", and an optional
    // service carries no dependency edge, so this also covers the soft
    // ordering rule: the provider is started first on the strength of
    // `consumes` alone.
    expect(handles!.recall).toBeDefined();
    await runtime.reconcile(new Set(["example.consumer"]));
    expect(
      runtime.list().find((item) => item.manifest.id === "example.consumer")
        ?.state,
    ).toBe("active");
    await expect(handles!.recall!.call("run", {})).rejects.toThrow(
      "Service unavailable",
    );
    await runtime.close();
  });
  it("rolls back a service registration that exceeds the provider's own permissions", async () => {
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "storage",
    );
    runtime.add(
      plugin(
        "example.provider",
        {
          activate: async () => ({
            services: {
              "example.provider.spawn": service(1, ["pal.process.spawn"]),
            },
          }),
        },
        {
          provides: {
            "example.provider.spawn": {
              contract: "example.recall",
              apiVersion: 1,
            },
          },
        },
      ),
    );
    await runtime.reconcile(new Set(["example.provider"]));
    expect(runtime.list()[0]?.state).toBe("error");
    expect(runtime.list()[0]?.error).toContain("Undeclared service permission");
    expect(runtime.services.resolve("example.provider.spawn")).toBeUndefined();
    await runtime.close();
  });
});
