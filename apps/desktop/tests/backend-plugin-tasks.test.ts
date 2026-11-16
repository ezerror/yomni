import { expect, it, vi } from "vitest";
import { PluginRuntime } from "@yomni/plugin-host";
import type {
  PluginContext,
  PluginManifest,
  PluginTaskContext,
  TaskHandle,
} from "@yomni/contracts/plugin";
import { yomni } from "../../../packages/plugin-sdk/src/yomni";
import { bindPluginModule } from "../../../packages/plugin-sdk/src/yomni-binding";

const bare = (id: string): PluginManifest => ({
  id,
  name: id,
  version: "1.0.0",
  apiVersion: 1,
  main: "embedded",
  permissions: [],
  declarations: {},
});
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function fixture(
  run: (context: PluginTaskContext) => Promise<unknown>,
  options: { permission?: boolean; dispose?: () => void } = {},
) {
  const producer = "example.tasks",
    consumer = "example.consumer",
    authority = "example.authority";
  const enabled = new Set([
    producer,
    consumer,
    ...(options.permission ? [authority] : []),
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async () => "storage",
  );
  let api!: PluginContext,
    source!: PluginContext,
    task!: TaskHandle,
    launchSignal!: AbortSignal;
  const writes = vi.fn(async () => true);
  if (options.permission)
    runtime.add({
      manifest: {
        ...bare(authority),
        contributions: ["permissions"],
        declarations: {
          provides: {
            permissions: [
              {
                id: `${authority}.use`,
                title: "Use authority",
                description: "Use authority",
                scope: "global",
              },
            ],
          },
        },
      },
      load: async () => ({
        activate: async () => ({
          permissions: [
            {
              id: `${authority}.use`,
              title: "Use authority",
              description: "Use authority",
              scope: "global",
            },
          ],
        }),
      }),
    });
  const read = {
    id: `${producer}.read`,
    title: "Read",
    readOnly: true,
    visibility: "public" as const,
    requiredPermissions: ["yomni.fs.read"],
    inputSchema: { type: "object" },
  };
  const write = {
    ...read,
    id: `${producer}.write`,
    title: "Write",
    readOnly: false,
    requiredPermissions: ["yomni.fs.write"],
  };
  const contract = { contract: "example.backend-tasks", apiVersion: 1 };
  runtime.add({
    manifest: {
      ...bare(producer),
      contributions: ["commands", "services"],
      permissions: [
        "yomni.fs.read",
        "yomni.fs.write",
        ...(options.permission ? [`${authority}.use`] : []),
      ],
      ...(options.permission
        ? { optionalPermissions: [`${authority}.use`] }
        : {}),
      provides: { [`${producer}.api`]: contract },
      declarations: { provides: { commands: [read, write] } },
    },
    load: async () =>
      bindPluginModule({
        activate: async (host) => {
          source = host;
          if (options.dispose) host.lifetime.defer(options.dispose);
          return {
            commands: [
              {
                ...read,
                run: async (_input, invocation) => ({
                  projectId: invocation.context.projectId,
                  sessionId: invocation.context.sessionId,
                  runId: invocation.context.runId,
                }),
              },
              { ...write, run: writes },
            ],
            services: {
              [`${producer}.api`]: {
                ...contract,
                methods: {
                  start: {
                    call: async (_input, context) => {
                      launchSignal = context.signal;
                      task = yomni.tasks.start({
                        title: "Background work",
                        context: {
                          sessionId: context.sessionId ?? "",
                          runId: "run",
                          signal: context.signal,
                        },
                        run,
                      });
                      return task.id;
                    },
                  },
                },
              },
            },
          };
        },
      }),
  });
  runtime.add({
    manifest: {
      ...bare(consumer),
      permissions: ["yomni.fs.read", "yomni.fs.write"],
      consumes: { tasks: { ...contract, autoBind: true } },
    },
    load: async () => ({
      activate: async (host) => {
        api = host;
      },
    }),
  });
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((entry) => enabled.has(entry.manifest.id))
      .map((entry) => entry.state),
  ).not.toContain("error");
  return {
    runtime,
    enabled,
    source: () => source,
    writes,
    task: () => task,
    launchSignal: () => launchSignal,
    start: (
      policy: { permissionBudget?: readonly string[]; readOnly?: boolean } = {},
    ) =>
      api.withCallPolicy!(policy, () =>
        api.services!.tasks!.call("start", {}, { sessionId: "session" }),
      ),
  };
}

it.each([false, true])(
  "hands an SDK task a fresh invocation after its launching RPC closes, retaining restrictions (%s)",
  async (readOnly) => {
    const entered = gate(),
      release = gate();
    const f = await fixture(async (task) => {
      entered.release();
      await release.promise;
      task.signal.throwIfAborted();
      const value = await yomni.command.execute("example.tasks.read", {});
      let denied = "";
      try {
        await yomni.command.execute("example.tasks.write", {});
      } catch (error) {
        denied = (error as Error).message;
      }
      task.update({ completed: 1, total: 1 });
      return { value, denied };
    });
    try {
      const id = await f.start({
        permissionBudget: readOnly
          ? ["yomni.fs.read", "yomni.fs.write"]
          : ["yomni.fs.read"],
        readOnly,
      });
      await entered.promise;
      expect(f.launchSignal().aborted).toBe(true);
      expect(f.runtime.tasks.snapshot(id as string)).toMatchObject({
        scope: "session",
        binding: { sessionId: "session" },
        status: "running",
      });
      release.release();
      const result = (await f.task().result()) as {
        value: unknown;
        denied: string;
      };
      expect(result.value).toMatchObject({
        sessionId: "session",
        runId: "run",
      });
      expect(result.denied).toMatch(
        readOnly ? /Read-only/ : /exceeds caller permissions/,
      );
      expect(f.writes).not.toHaveBeenCalled();
    } finally {
      release.release();
      await f.runtime.close();
    }
  },
);

it("waits for real task cleanup before disposing the plugin", async () => {
  const entered = gate(),
    release = gate(),
    events: string[] = [];
  let signal!: AbortSignal;
  const f = await fixture(
    async (task) => {
      signal = task.signal;
      entered.release();
      await release.promise;
      events.push("settled");
      return "late";
    },
    {
      dispose: () => {
        events.push("disposed");
      },
    },
  );
  try {
    await f.start();
    await entered.promise;
    f.enabled.delete("example.tasks");
    const stopped = f.runtime.reconcile(f.enabled);
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    expect(events).toEqual([]);
    release.release();
    await stopped;
    expect(events).toEqual(["settled", "disposed"]);
    await expect(f.task().result()).rejects.toThrow();
  } finally {
    release.release();
    await f.runtime.close();
  }
});

it("permanently revokes an admitted task when its optional permission disappears without stopping its owner", async () => {
  const entered = gate(),
    release = gate();
  let signal!: AbortSignal,
    denied = false;
  const f = await fixture(
    async (task) => {
      signal = task.signal;
      entered.release();
      await release.promise;
      try {
        await yomni.command.execute("example.tasks.read", {});
      } catch {
        denied = true;
      }
      return "late";
    },
    { permission: true },
  );
  try {
    await f.start();
    await entered.promise;
    const generation = f
      .source()
      .catalog!.list()
      .find((entry) => entry.manifest.id === "example.tasks")?.generation;
    f.enabled.delete("example.authority");
    await f.runtime.reconcile(f.enabled);
    expect(signal.aborted).toBe(true);
    expect(f.runtime.available("example.tasks")).toBe(true);
    f.enabled.add("example.authority");
    await f.runtime.reconcile(f.enabled);
    expect(
      f
        .source()
        .catalog!.list()
        .find((entry) => entry.manifest.id === "example.tasks")?.generation,
    ).toBe(generation);
    release.release();
    await vi.waitFor(() => expect(denied).toBe(true));
    await expect(f.task().result()).rejects.toThrow();
  } finally {
    release.release();
    await f.runtime.close();
  }
});

it("does not inherit the loading caller's invocation in owner activation or finalization", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  let caller!: PluginContext;
  let activationPolicy: unknown = "unset",
    activationCaller: unknown = "unset",
    cleanupPolicy: unknown = "unset";
  const contract = { contract: "example.lazy", apiVersion: 1 };
  runtime.add({
    manifest: {
      ...bare("example.lazy"),
      provides: { "example.lazy.api": contract },
    },
    load: async () => ({
      activate: async (host) => {
        activationPolicy = runtime.currentCallPolicy();
        activationCaller = runtime.currentServiceCall("example.consumer");
        host.lifetime.finalize(() => {
          cleanupPolicy = runtime.currentCallPolicy();
        });
        return {
          services: {
            "example.lazy.api": {
              ...contract,
              methods: {
                inspect: {
                  call: async (_input, context) => ({
                    caller: context.caller,
                    readOnly: context.callerAuthority?.readOnly,
                  }),
                },
              },
            },
          },
        };
      },
    }),
  });
  runtime.add({
    manifest: {
      ...bare("example.consumer"),
      consumes: {
        lazy: {
          ...contract,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    },
    load: async () => ({
      activate: async (host) => {
        caller = host;
      },
    }),
  });
  try {
    await runtime.reconcile(
      new Set(["example.lazy", "example.consumer"]),
      {},
      new Set(["example.consumer"]),
    );
    const value = await caller.withCallPolicy!(
      { permissionBudget: [], readOnly: true },
      async () => {
        const handle = await caller.selectService!("lazy", {
          provider: "example.lazy",
          service: "example.lazy.api",
        });
        return handle.call("inspect", {});
      },
    );
    expect(activationPolicy).toBeUndefined();
    expect(activationCaller).toBeUndefined();
    expect(value).toEqual({ caller: "example.consumer", readOnly: true });
    await caller.withCallPolicy!({ permissionBudget: [], readOnly: true }, () =>
      runtime.close(),
    );
    expect(cleanupPolicy).toBeUndefined();
  } finally {
    await runtime.close();
  }
});
