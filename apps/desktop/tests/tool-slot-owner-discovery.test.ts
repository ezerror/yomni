import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, expect, it, vi } from "vitest";
import type {
  PluginSlotRequest,
  PluginSlotSnapshot,
  ToolContext,
  ServiceCallScope,
} from "@yomni/contracts";
import type { AgentToolViewInput } from "@yomni/contracts/agent-tools";
import type { PluginSource } from "@yomni/plugin-host";
import { createToolProvider } from "@yomni/plugin-sdk/tool-provider";
import { PluginService } from "../src/main/plugins/plugin-service";
import { ToolSlotService } from "../src/main/plugin-surfaces/tool-slot-service";
import { agentToolsRuntime } from "../../../tools/test-fixtures/agent-tools-runtime";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function fixture({ dormant = false, live = false } = {}) {
  const slot = "example.presentation.result";
  const original = "example.original";
  const replacement = "example.replacement";
  const sources = new Map<string, PluginSource>();
  const loads = new Map<string, number>();
  const add = (source: PluginSource) => {
    sources.set(source.manifest.id, source);
  };
  const call = { id: "call", name: "shared_tool", input: {} };
  let provenance: string | undefined = original;
  let releaseExecution!: () => void, enteredExecution!: () => void;
  const executingGate = new Promise<void>((resolve) => {
    releaseExecution = resolve;
  });
  const executionEntered = new Promise<void>((resolve) => {
    enteredExecution = resolve;
  });
  const manifest = (id: string) => ({
    id,
    name: id,
    version: "1",
    apiVersion: 1 as const,
    main: "test",
    permissions: [],
    declarations: {},
  });
  const kinds = [
    {
      id: "example.presentation.tool",
      version: 1,
      extends: [{ id: "yomni.ui.tool.presentation", version: 1 }],
    },
  ];
  const slots = [
    { id: slot, version: 1, kind: { id: kinds[0]!.id, version: 1 } },
  ];
  add({
    manifest: {
      ...manifest("example.presentation"),
      contributions: ["kinds", "slots"],
      declarations: { provides: { kinds, slots } },
    },
    load: async () => ({ activate: async () => ({ kinds, slots }) }),
  });
  add({
    manifest: {
      ...manifest("example.records"),
      provides: {
        "example.records.query": {
          contract: "yomni.conversations.workflow.query",
          apiVersion: 1,
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        services: {
          "example.records.query": {
            contract: "yomni.conversations.workflow.query",
            apiVersion: 1,
            methods: {
              get: {
                call: async () => ({
                  id: "session",
                  projectId: "project",
                  messages: live
                    ? []
                    : [
                        { role: "assistant", content: "", toolCalls: [call] },
                        {
                          role: "tool",
                          toolCallId: call.id,
                          content: '{"value":"recorded"}',
                          ...(provenance
                            ? { toolProvenance: { owner: provenance } }
                            : {}),
                        },
                      ],
                }),
              },
            },
          },
        },
      }),
    }),
  });
  for (const id of [original, replacement]) {
    const definition = {
      id: call.name,
      title: "Shared tool",
      description: "Fixture tool",
      inputSchema: { type: "object" },
      requiredPermissions: [],
    };
    const inspect = {
      id: `${id}.inspect`,
      title: "Inspect tool record",
      visibility: "private" as const,
      requiredPermissions: [],
      readOnly: true,
      inputSchema: { type: "object" },
    };
    const slotContributions = ["shared_tool", "unrelated_tool"].map((name) => ({
      id: `${id}.${name}`,
      target: { slot, version: 1 },
      content: {
        component: { module: "result", export: "default" },
        toolNames: [name],
        props: {},
      },
      commands: [inspect.id],
    }));
    add({
      manifest: {
        ...manifest(id),
        contributions: ["slotContributions", "commands"],
        declarations: {
          provides: { commands: [inspect] },
          consumes: { slots: slotContributions },
        },
        hostRenderers: { result: { root: "ui", entry: "result.js" } },
        ...(id === original
          ? {
              tools: [definition],
              provides: {
                [`${id}.tools`]: {
                  contract: "yomni.tools.provider",
                  apiVersion: 1,
                  transport: "reference" as const,
                },
              },
              consumes: {
                toolAuthorizations: {
                  contract: "yomni.tools.authorizations",
                  apiVersion: 1,
                  transport: "reference" as const,
                  autoBind: true,
                  optional: true,
                  bindingMode: "dynamic" as const,
                },
              },
            }
          : {}),
      },
      load: async () => ({
        activate: async (host) => {
          loads.set(id, (loads.get(id) ?? 0) + 1);
          return {
            slotContributions,
            commands: [
              {
                ...inspect,
                run: (_input, execution) => ({
                  owner: id,
                  result: execution.request.tool?.result ?? null,
                }),
              },
            ],
            ...(id === original
              ? {
                  services: {
                    [`${id}.tools`]: createToolProvider(host, [
                      {
                        definition,
                        execute: async () => {
                          enteredExecution();
                          await executingGate;
                          return { value: "live" };
                        },
                      },
                    ]),
                  },
                }
              : {}),
          };
        },
      }),
    });
  }
  const owner = await agentToolsRuntime({
    sources: [...sources.values()].filter(
      (source) => !dormant || source.manifest.id !== original,
    ),
    configure: (runtime) => {
      if (dormant) runtime.add(sources.get(original)!);
    },
  });
  const { runtime, client, enabled: wanted } = owner;
  if (dormant) {
    wanted.add(original);
    await runtime.reconcile(
      wanted,
      {},
      new Set([...wanted].filter((id) => id !== original)),
    );
  }
  let executor: Awaited<ReturnType<typeof client.openExecutor>> | undefined;
  let executing: Promise<string> | undefined;
  cleanup.push(async () => {
    releaseExecution();
    await executing;
    await executor?.close();
    await owner.close();
  });
  if (live) {
    const context = {
      projectId: "project",
      sessionId: "session",
      runId: "run",
      signal: new AbortController().signal,
    };
    executor = await client.openExecutor(context);
    executing = executor.execute(call, context);
    await executionEntered;
  }
  const settings = vi.fn(async () => ({
    tools: [{ owner: replacement, definition: { id: "shared_tool" } }],
  }));
  const service = Object.create(PluginService.prototype) as PluginService;
  Object.assign(service, {
    runtime,
    sources,
    operations: new AsyncLocalStorage<ToolContext>(),
    toolsClient: { settings },
    hostRenderer: vi.fn(
      async (owner: string) => `${owner}:${loads.get(owner)}`,
    ),
  });
  const view = vi.fn(
    async (input: AgentToolViewInput, scope: ServiceCallScope) => {
      const result = await client.view(input, scope);
      return { ...result, request: { ...result.request, id: slot } };
    },
  );
  const toolSlots = new ToolSlotService(service, { view });
  const binding = {
    sessionId: "session",
    callId: "call",
    phase: "result" as const,
    locale: "en",
  };
  const open = async () => {
    const { token } = await toolSlots.open(1, binding);
    const invoke = (input: PluginSlotRequest) =>
      toolSlots.call(1, token, input);
    const mounted = (await invoke({
      operation: "mount",
      slot,
      context: {},
    })) as {
      id: string;
      snapshot: PluginSlotSnapshot;
    };
    return { invoke, ...mounted };
  };
  return {
    runtime,
    wanted,
    loads,
    settings,
    service,
    open,
    original,
    replacement,
    setProvenance: (owner?: string) => {
      provenance = owner;
    },
  };
}

it.each([false, true])(
  "uses active %s live provenance without rediscovering settings or adopting a same-name renderer",
  async (live) => {
    const f = await fixture({ live });
    const mount = await f.open();
    expect(mount.snapshot.contributions.map((row) => row.owner)).toEqual([
      f.original,
    ]);
    expect(f.settings).not.toHaveBeenCalled();
    expect(
      await mount.invoke({
        operation: "module",
        mount: mount.id,
        handle: mount.snapshot.contributions[0]!.handle,
      }),
    ).toEqual({ source: `${f.original}:1`, export: "default" });
    expect(
      await mount.invoke({ operation: "snapshot", mount: mount.id }),
    ).toMatchObject({ contributions: [{ owner: f.original }] });
    expect(
      await mount.invoke({
        operation: "invoke",
        mount: mount.id,
        handle: mount.snapshot.contributions[0]!.handle,
        command: `${f.original}.inspect`,
        input: {},
      }),
    ).toEqual({
      owner: f.original,
      result: live ? null : '{"value":"recorded"}',
    });
    expect(f.settings).not.toHaveBeenCalled();
  },
);

it("rejects a disabled recorded provider and replaces stale handles after its next activation", async () => {
  const f = await fixture();
  const mount = await f.open();
  const handle = mount.snapshot.contributions[0]!.handle;
  f.wanted.delete(f.original);
  await f.runtime.reconcile(f.wanted);
  await expect(
    mount.invoke({ operation: "module", mount: mount.id, handle }),
  ).rejects.toThrow("Tool provider unavailable");
  expect(f.settings).toHaveBeenCalledOnce();
  f.wanted.add(f.original);
  await f.runtime.reconcile(f.wanted);
  await expect(
    mount.invoke({ operation: "module", mount: mount.id, handle }),
  ).rejects.toThrow("Stale slot contribution");
  const next = (await mount.invoke({
    operation: "snapshot",
    mount: mount.id,
  })) as PluginSlotSnapshot;
  expect(next.contributions.map((row) => row.owner)).toEqual([f.original]);
  expect(
    await mount.invoke({
      operation: "module",
      mount: mount.id,
      handle: next.contributions[0]!.handle,
    }),
  ).toEqual({ source: `${f.original}:2`, export: "default" });
  expect(f.settings).toHaveBeenCalledOnce();
});

it("retains settings discovery for a dormant recorded provider before using its active presentation", async () => {
  const f = await fixture({ dormant: true });
  expect(f.runtime.available(f.original)).toBe(false);
  expect(f.runtime.canDemand(f.original)).toBe(true);
  f.settings.mockImplementationOnce(async () => {
    await f.runtime.demand(f.original);
    return {
      tools: [{ owner: f.replacement, definition: { id: "shared_tool" } }],
    };
  });
  const mount = await f.open();
  expect(f.loads.get(f.original)).toBe(1);
  expect(mount.snapshot.contributions.map((row) => row.owner)).toEqual([
    f.original,
  ]);
  expect(f.settings).toHaveBeenCalledOnce();
  await mount.invoke({ operation: "snapshot", mount: mount.id });
  expect(f.settings).toHaveBeenCalledOnce();
});

it("discovers dynamic ownership when history has no provider and still requires the slot owner", async () => {
  const f = await fixture();
  f.setProvenance();
  const mount = await f.open();
  expect(mount.snapshot.contributions.map((row) => row.owner)).toEqual([
    f.replacement,
  ]);
  expect(f.settings).toHaveBeenCalledOnce();
  f.setProvenance(f.original);
  f.wanted.delete("example.presentation");
  await f.runtime.reconcile(f.wanted);
  await expect(f.open()).rejects.toThrow(
    "Tool presentation provider unavailable",
  );
  expect(f.settings).toHaveBeenCalledOnce();
});
