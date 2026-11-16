import { expect, it, vi } from "vitest";
import { ToolRegistry } from "@yomni/tool-runtime";
import { AgentPluginRuntime } from "@yomni/agent-host";
import { parsePluginManifest } from "@yomni/plugin-host";
import type {
  PluginContributions,
  ToolContext,
  ToolDefinition,
} from "@yomni/contracts";
import { ToolExecutor, type ToolApproval } from "@yomni/tool-runtime";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const context = (): ToolContext => ({
  projectId: "p",
  sessionId: "s",
  runId: "r",
  signal: new AbortController().signal,
});
const definition: ToolDefinition = {
  id: "lazy_tool",
  title: "Lazy tool",
  description: "A declared tool",
  requiredPermissions: ["yomni.network.fetch"],
  inputSchema: {
    type: "object",
    properties: { value: { type: "number" } },
    required: ["value"],
    additionalProperties: false,
  },
  workspaceEffects: "input",
};

async function fixture(
  options: {
    approve?: ToolApproval;
    changeDefinition?: boolean;
    requiredMissing?: boolean;
    loadGate?: ReturnType<typeof gate>;
  } = {},
) {
  let enabled = true;
  const registry = new ToolRegistry();
  // This is the independent model catalog policy, not the plugin's activation policy.
  registry.loadingMode = () => "resident";
  const runtime = new AgentPluginRuntime(
    registry,
    () => enabled,
    async () => "fixture-storage",
  );
  const order: string[] = [];
  const loading = gate();
  const execute = vi.fn(async (input: unknown, call: ToolContext) => {
    order.push(`${call.toolCallId}:execute`);
    return { input };
  });
  const loadProvider = vi.fn(async () => ({
    activate: async () => ({
      services: {
        "example.provider.records": {
          contract: "example.records",
          apiVersion: 1,
          methods: { read: { call: async () => "ready" } },
        },
      },
    }),
  }));
  runtime.add({
    manifest: parsePluginManifest({
      apiVersion: 1,
      id: "example.provider",
      name: "Provider",
      version: "1.0.0",
      main: "embedded",
      permissions: [],
      declarations: {},
      provides: {
        "example.provider.records": {
          contract: "example.records",
          apiVersion: 1,
        },
      },
    }),
    load: loadProvider,
  });
  const manifest = parsePluginManifest({
    apiVersion: 1,
    id: "example.lazy",
    name: "Lazy",
    version: "1.0.0",
    main: "embedded",
    declarations: {},
    permissions: ["yomni.network.fetch", "yomni.tools.intercept"],
    contributions: ["toolHooks"],
    tools: [definition],
    consumes: {
      records: {
        contract: options.requiredMissing
          ? "example.absent"
          : "example.records",
        apiVersion: 1,
        autoBind: true,
      },
      optional: {
        contract: "example.optional",
        apiVersion: 1,
        autoBind: true,
        optional: true,
      },
    },
  });
  const load = vi.fn(async () => {
    loading.resolve();
    await options.loadGate?.promise;
    return {
      activate: async (
        activation: import("@yomni/contracts").PluginContext,
      ): Promise<PluginContributions> => {
        expect(activation.services?.optional).toBeUndefined();
        expect(await activation.services!.records!.call("read", {})).toBe(
          "ready",
        );
        return {
          tools: [
            {
              definition: options.changeDefinition
                ? { ...manifest.tools![0]!, title: "Changed" }
                : manifest.tools![0]!,
              hasWorkspaceEffects: () => false,
              prepare: async (input) => ({
                input,
                preview: { safe: true },
                executionTimeoutMs: 1000,
              }),
              execute,
            },
          ],
          toolHooks: [
            {
              id: "guard",
              toolNames: [definition.id],
              guard: async ({ call }) => {
                order.push(`${call.id}:guard`);
              },
            },
          ],
        };
      },
    };
  });
  runtime.add({ manifest, load });
  const approve = vi.fn(
    options.approve ??
      (async (call) => {
        order.push(`${call.id}:approve`);
        return true;
      }),
  );
  const executor = new ToolExecutor(
    registry,
    approve,
    new Set(["yomni.network.fetch"]),
  );
  const wanted = new Set(["example.provider", "example.lazy"]);
  await runtime.reconcile(wanted, {}, new Set());
  return {
    registry,
    runtime,
    executor,
    load,
    loadProvider,
    execute,
    approve,
    order,
    manifest,
    loading: loading.promise,
    call: (id: string, value: unknown = { value: 1 }) =>
      executor.execute({ id, name: definition.id, input: value }, context()),
    disable: async () => {
      enabled = false;
      await runtime.reconcile(new Set(), {}, new Set());
    },
    enable: async () => {
      enabled = true;
      await runtime.reconcile(wanted, {}, new Set());
    },
  };
}

it("lists manifest tools without loading code, validates before demand and executes through the existing policy pipeline", async () => {
  const f = await fixture();
  try {
    expect(f.executor.definitions(context())).toMatchObject([
      {
        id: definition.id,
        loadingMode: "resident",
        inputSchema: definition.inputSchema,
      },
    ]);
    expect(f.executor.hasWorkspaceEffects(definition.id, {}, context())).toBe(
      true,
    );
    expect(
      await f.executor.observeToolInput(
        { id: "preview", name: definition.id, delta: "{" },
        context(),
      ),
    ).toBeUndefined();
    expect(f.load).not.toHaveBeenCalled();
    expect(f.loadProvider).not.toHaveBeenCalled();
    expect(await f.call("invalid", { value: "wrong" })).toContain(
      "INVALID_ARGUMENTS",
    );
    const denied = new ToolExecutor(f.registry, f.approve, new Set());
    expect(
      await denied.execute(
        { id: "denied", name: definition.id, input: { value: 1 } },
        context(),
      ),
    ).toContain("not granted");
    expect(f.load).not.toHaveBeenCalled();
    const results = await Promise.all([f.call("first"), f.call("second")]);
    expect(results.map((result) => JSON.parse(result))).toEqual([
      { input: { value: 1 } },
      { input: { value: 1 } },
    ]);
    expect(f.load).toHaveBeenCalledOnce();
    expect(f.loadProvider).toHaveBeenCalledOnce();
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.approve.mock.calls[0]![0].approvalPreview).toEqual({ safe: true });
    for (const id of ["first", "second"]) {
      expect(f.order.indexOf(`${id}:guard`)).toBeLessThan(
        f.order.indexOf(`${id}:approve`),
      );
      expect(f.order.indexOf(`${id}:approve`)).toBeLessThan(
        f.order.indexOf(`${id}:execute`),
      );
    }
    expect(f.executor.hasWorkspaceEffects(definition.id, {}, context())).toBe(
      false,
    );
  } finally {
    await f.runtime.close();
  }
});

it("hides tools whose required dependency is unavailable while optional absence does not block metadata", async () => {
  const f = await fixture({ requiredMissing: true });
  try {
    expect(f.executor.definitions(context())).toEqual([]);
    expect(await f.call("missing")).toContain("TOOL_UNAVAILABLE");
    expect(f.load).not.toHaveBeenCalled();
    expect(f.loadProvider).not.toHaveBeenCalled();
  } finally {
    await f.runtime.close();
  }
});

it("refuses an implementation whose definition differs from its reserved declaration before approval", async () => {
  const f = await fixture({ changeDefinition: true });
  try {
    expect(await f.call("changed")).toContain("manifest declarations");
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.registry.get(definition.id)).toBeUndefined();
    expect(f.executor.definitions(context())).toEqual([]);
  } finally {
    await f.runtime.close();
  }
});

it("does not revive a stopped generation when its old approval completes after re-enable", async () => {
  const entered = gate(),
    release = gate();
  const f = await fixture({
    approve: async () => {
      entered.resolve();
      await release.promise;
      return true;
    },
  });
  try {
    const pending = f.call("old");
    await entered.promise;
    await f.disable();
    expect(f.executor.definitions(context())).toEqual([]);
    await f.enable();
    expect(f.executor.definitions(context())).toMatchObject([
      { id: definition.id },
    ]);
    release.resolve();
    expect(await pending).toContain("TOOL_CHANGED");
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.load).toHaveBeenCalledOnce();
    expect(JSON.parse(await f.call("new"))).toEqual({ input: { value: 1 } });
    expect(f.load).toHaveBeenCalledTimes(2);
    expect(f.execute).toHaveBeenCalledOnce();
  } finally {
    release.resolve();
    await f.runtime.close();
  }
});

it("cancels revoked activation demand and does not let another owner replace the declaration", async () => {
  const blocked = gate();
  const f = await fixture({ loadGate: blocked });
  try {
    expect(() =>
      f.registry.register(
        "example.other",
        {
          definition,
          hasWorkspaceEffects: () => false,
          execute: async () => true,
        },
        "1.0.0",
      ),
    ).toThrow("already registered");
    const pending = f.call("old");
    // The provider load proves demand was scheduled; release the module only after revocation.
    await f.loading;
    const disabled = f.disable();
    blocked.resolve();
    await disabled;
    expect(await pending).toContain("authorization was withdrawn");
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.executor.definitions(context())).toEqual([]);
  } finally {
    blocked.resolve();
    await f.runtime.close();
  }
});
