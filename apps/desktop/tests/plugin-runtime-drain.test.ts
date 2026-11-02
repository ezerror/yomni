import { afterEach, expect, it, vi } from "vitest";
import { parsePluginManifest, PluginRuntime } from "@anypal/plugin-host";
import type {
  PluginContext,
  PluginFinalizationLease,
  PluginManifest,
  PluginModule,
  ServiceHandle,
} from "@anypal/contracts";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(
  options: { failCleanup?: boolean; blockProjectionCleanup?: boolean } = {},
) {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "fixture-storage",
  );
  const contexts = new Map<string, PluginContext>();
  const order: string[] = [];
  const saved: unknown[] = [];
  const projected: unknown[] = [];
  const releaseWriter = gate();
  const writerEntered = gate();
  const projectionReady = gate();
  const projectionCompleted = gate();
  const cleanupEntered = gate();
  const releaseCleanup = gate();
  const listeners = new Set<(value: unknown) => void>();
  let runLease!: PluginFinalizationLease;
  let storageHandle!: ServiceHandle;
  let runHandle!: ServiceHandle;
  let projectionDispose: Promise<void> | undefined;
  const add = (
    id: string,
    module: PluginModule,
    manifest: Partial<PluginManifest> = {},
  ) =>
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: id,
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions: [],
        declarations: {},
        ...manifest,
      }),
      load: async () => module,
    });

  add(
    "example.storage",
    {
      activate: async (context) => {
        contexts.set("storage", context);
        context.lifetime.defer(() => {
          order.push("storage-disposed");
          if (options.failCleanup) throw new Error("storage close failed");
        });
        return {
          services: {
            "example.storage.records": {
              contract: "example.records",
              apiVersion: 1,
              methods: {
                save: {
                  call: async (value, call) => {
                    call.signal.throwIfAborted();
                    saved.push(value);
                    order.push("terminal-saved");
                    return { saved: true };
                  },
                },
              },
            },
          },
        };
      },
      deactivate: async () => {
        order.push("storage-deactivated");
      },
    },
    {
      provides: {
        "example.storage.records": {
          contract: "example.records",
          apiVersion: 1,
        },
      },
    },
  );

  add(
    "example.run",
    {
      activate: async (context) => {
        contexts.set("run", context);
        storageHandle = context.services!.records!;
        context.lifetime.defer(() => {
          order.push("run-disposed");
        });
        context.lifetime.finalize(async (lease) => {
          runLease = lease;
          writerEntered.resolve();
          await releaseWriter.promise;
          lease.assertActive();
          const terminal = { status: "completed", output: "persisted result" };
          await storageHandle.call("save", terminal);
          expect(listeners.size).toBe(1);
          for (const emit of listeners) emit(terminal);
          order.push("terminal-published");
          await projectionCompleted.promise;
          lease.assertActive();
          order.push("run-finalized");
        });
        return {
          services: {
            "example.run.events": {
              contract: "example.execution",
              apiVersion: 1,
              methods: { start: { call: async () => ({ accepted: true }) } },
              events: {
                terminal: {
                  completion: true,
                  subscribe: (emit) => {
                    listeners.add(emit);
                    projectionReady.resolve();
                    return () => {
                      listeners.delete(emit);
                      order.push("projection-unsubscribed");
                    };
                  },
                },
              },
            },
          },
        };
      },
      deactivate: async () => {
        order.push("run-deactivated");
      },
    },
    {
      consumes: {
        records: { contract: "example.records", apiVersion: 1, autoBind: true },
      },
      provides: {
        "example.run.events": { contract: "example.execution", apiVersion: 1 },
      },
    },
  );

  add(
    "example.projection",
    {
      activate: async (context) => {
        contexts.set("projection", context);
        runHandle = context.services!.execution!;
        const events = runHandle.subscribe("terminal");
        const terminal = events.next().then((event) => {
          if (!event.done) {
            expect(listeners.size).toBe(1);
            projected.push(event.value);
            order.push("terminal-projected");
            projectionCompleted.resolve();
          }
        });
        // Teardown can revoke this outstanding pull; drain observes the same result below.
        void terminal.catch(() => {});
        context.lifetime.finalize(async (lease) => {
          await terminal;
          lease.assertActive();
          order.push("projection-flushed");
        });
        context.lifetime.defer(async () => {
          order.push("projection-disposed");
          await events.return?.();
          if (options.blockProjectionCleanup) {
            cleanupEntered.resolve();
            await releaseCleanup.promise;
          }
        });
        context.signal.addEventListener(
          "abort",
          () => {
            order.push("projection-requested-early-disposal");
            projectionDispose = context.lifetime.dispose();
            void projectionDispose.catch(() => {});
          },
          { once: true },
        );
      },
      deactivate: async () => {
        order.push("projection-deactivated");
        if (options.failCleanup)
          throw new Error("projection deactivate failed");
      },
    },
    {
      consumes: {
        execution: {
          contract: "example.execution",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
  );

  await runtime.reconcile(
    new Set(["example.storage", "example.run", "example.projection"]),
  );
  expect(runtime.list().every((entry) => entry.state === "active")).toBe(true);
  await projectionReady.promise;
  return {
    runtime,
    contexts,
    order,
    saved,
    projected,
    listeners,
    releaseWriter,
    writerEntered,
    cleanupEntered,
    releaseCleanup,
    storageHandle,
    runHandle,
    runLease: () => runLease,
    projectionDispose: () => projectionDispose,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

it("rejects ordinary ingress while an existing run finalizer saves and delivers its terminal projection", async () => {
  const f = await fixture();
  await expect(f.runHandle.call("start", {})).resolves.toEqual({
    accepted: true,
  });
  const closing = f.runtime.close();
  await f.writerEntered.promise;
  expect(f.order).toContain("projection-requested-early-disposal");
  for (const [name, context] of f.contexts) {
    expect(context.signal.aborted, name).toBe(true);
    expect(context.lifetime.revokedSignal.aborted, name).toBe(false);
    expect(f.runtime.available(`example.${name}`)).toBe(false);
  }
  expect(f.listeners.size).toBe(1);
  expect(f.order).not.toContain("projection-disposed");
  await expect(
    f.storageHandle.call("save", { unexpected: true }),
  ).rejects.toThrow(/unavailable|disabled/i);
  await expect(f.runHandle.call("start", {})).rejects.toThrow(
    /unavailable|disabled/i,
  );
  expect(() => f.runHandle.subscribe("terminal")).toThrow(
    /unavailable|disabled/i,
  );
  expect(() => f.runtime.serviceHandle("example.run", "records")).toThrow(
    /unavailable/i,
  );
  f.releaseWriter.resolve();
  await closing;
  await f.projectionDispose();
  expect(f.saved).toEqual([
    { status: "completed", output: "persisted result" },
  ]);
  expect(f.projected).toEqual(f.saved);
  for (const marker of [
    "projection-unsubscribed",
    "projection-disposed",
    "run-disposed",
    "storage-disposed",
  ])
    expect(f.order.indexOf(marker)).toBeGreaterThan(
      f.order.indexOf("projection-flushed"),
    );
  expect(f.order.indexOf("terminal-saved")).toBeLessThan(
    f.order.indexOf("terminal-projected"),
  );
  expect(f.order.indexOf("run-finalized")).toBeLessThan(
    f.order.indexOf("projection-disposed"),
  );
  expect(f.order.indexOf("projection-deactivated")).toBeLessThan(
    f.order.indexOf("run-deactivated"),
  );
  expect(f.order.indexOf("run-deactivated")).toBeLessThan(
    f.order.indexOf("storage-deactivated"),
  );
  expect(f.runLease().signal.aborted).toBe(true);
  expect(() => f.runLease().assertActive()).toThrow();
  await expect(f.storageHandle.call("save", { stale: true })).rejects.toThrow(
    /unavailable|disabled/i,
  );
  expect(f.listeners.size).toBe(0);
});

it("records failed cleanup and continues releasing other plugins after terminal projection completes", async () => {
  const f = await fixture({ failCleanup: true });
  const closing = f.runtime.close();
  await f.writerEntered.promise;
  f.releaseWriter.resolve();
  await closing;
  expect(f.saved).toEqual(f.projected);
  expect(f.saved).toHaveLength(1);
  expect(f.order).toEqual(
    expect.arrayContaining([
      "projection-disposed",
      "projection-deactivated",
      "run-disposed",
      "run-deactivated",
      "storage-disposed",
      "storage-deactivated",
    ]),
  );
  expect(
    f.runtime.list().find((entry) => entry.manifest.id === "example.projection")
      ?.state,
  ).toBe("error");
  expect(
    f.runtime.list().find((entry) => entry.manifest.id === "example.storage")
      ?.state,
  ).toBe("error");
  expect(
    f.runtime.list().find((entry) => entry.manifest.id === "example.run")
      ?.state,
  ).toBe("inactive");
});

it("waits for a projection disposer before closing its run and storage providers", async () => {
  vi.useFakeTimers();
  const f = await fixture({ blockProjectionCleanup: true });
  const closing = f.runtime.close();
  await f.writerEntered.promise;
  f.releaseWriter.resolve();
  await f.cleanupEntered.promise;
  let settled = false;
  void closing.then(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(settled).toBe(false);
  f.releaseCleanup.resolve();
  await closing;
  expect(f.saved).toEqual(f.projected);
  expect(f.saved).toHaveLength(1);
  expect(f.order).toEqual(
    expect.arrayContaining([
      "projection-deactivated",
      "run-disposed",
      "run-deactivated",
      "storage-disposed",
      "storage-deactivated",
    ]),
  );
  expect(
    f.runtime.list().find((entry) => entry.manifest.id === "example.projection")
      ?.state,
  ).toBe("inactive");
  expect(f.listeners.size).toBe(0);
  await expect(f.runHandle.call("start", {})).rejects.toThrow(
    /unavailable|disabled/i,
  );
});

it("waits without a default deadline and rejects late publication after explicit cancellation", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  const closing = f.runtime.close();
  await f.writerEntered.promise;
  expect(f.listeners.size).toBe(1);
  let settled = false;
  void closing.then(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(settled).toBe(false);
  expect(f.runLease().signal.aborted).toBe(false);
  for (const context of f.contexts.values())
    context.lifetime.revoke(new Error("Explicitly cancelled"));
  await closing;
  expect(f.order).toEqual(
    expect.arrayContaining([
      "projection-disposed",
      "run-disposed",
      "storage-disposed",
    ]),
  );
  expect(
    f.runtime.list().filter((entry) => entry.state === "error").length,
  ).toBeGreaterThanOrEqual(2);
  expect(f.runLease().signal.aborted).toBe(true);
  f.releaseWriter.resolve();
  await Promise.resolve();
  await expect(f.storageHandle.call("save", { stale: true })).rejects.toThrow(
    /unavailable|disabled/i,
  );
  expect(f.saved).toEqual([]);
  expect(f.projected).toEqual([]);
  expect(f.listeners.size).toBe(0);
});
