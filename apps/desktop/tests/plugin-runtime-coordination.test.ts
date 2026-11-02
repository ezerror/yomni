import { afterEach, expect, it, vi } from "vitest";
import { parsePluginManifest, PluginRuntime } from "@anypal/plugin-host";
import type { PluginContext, PluginModule } from "@anypal/contracts";

const manifest = (id: string) =>
  parsePluginManifest({
    id,
    name: id,
    version: "1",
    apiVersion: 1,
    main: "embedded",
    permissions: [],
    declarations: {},
  });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
afterEach(() => vi.useRealTimers());

it("serializes simultaneous activation requests and shuts down their single instance once", async () => {
  const loading = deferred<PluginModule>();
  const activate = vi.fn(async () => {});
  const deactivate = vi.fn(async () => {});
  const load = vi.fn(() => loading.promise);
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  runtime.add({ manifest: manifest("example.shared"), load });
  const a = runtime.reconcile(new Set(["example.shared"]));
  const b = runtime.reconcile(new Set(["example.shared"]));
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  loading.resolve({ activate, deactivate });
  await Promise.all([a, b]);
  expect(activate).toHaveBeenCalledTimes(1);
  expect(runtime.available("example.shared")).toBe(true);
  await Promise.all([runtime.close(), runtime.close()]);
  expect(deactivate).toHaveBeenCalledTimes(1);
});

it("finishes a queued activation before a queued removal and rejects nested mutation without deadlock", async () => {
  const activated = deferred<void>();
  const release = deferred<void>();
  const stopped = vi.fn();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  runtime.add({
    manifest: manifest("example.one"),
    load: async () => ({
      activate: async () => {
        await expect(runtime.reconcile(new Set())).rejects.toThrow(
          "nested mutation",
        );
        await expect(runtime.close()).rejects.toThrow("nested mutation");
        activated.resolve();
        await release.promise;
      },
      deactivate: async () => {
        stopped();
      },
    }),
  });
  const start = runtime.reconcile(new Set(["example.one"]));
  await activated.promise;
  const remove = runtime.remove("example.one");
  release.resolve();
  await Promise.all([start, remove]);
  expect(runtime.list()).toEqual([]);
  expect(stopped).toHaveBeenCalledTimes(1);
  await runtime.close();
});

it("waits for activation without a default deadline, and reactivation gets a new lifetime", async () => {
  vi.useFakeTimers();
  const late = deferred<void>();
  const contexts: PluginContext[] = [];
  let attempt = 0;
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  runtime.add({
    manifest: manifest("example.slow"),
    load: async () => ({
      activate: async (context) => {
        contexts.push(context);
        if (++attempt === 1) await late.promise;
        return {};
      },
    }),
  });
  const first = runtime.reconcile(new Set(["example.slow"]));
  let settled = false;
  void first.finally(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(60000);
  expect(settled).toBe(false);
  expect(contexts[0]!.signal.aborted).toBe(false);
  late.resolve();
  await first;
  expect(runtime.available("example.slow")).toBe(true);
  await runtime.reconcile(new Set());
  expect(contexts[0]!.signal.aborted).toBe(true);
  await runtime.reconcile(new Set(["example.slow"]));
  expect(contexts).toHaveLength(2);
  expect(contexts[1]!.signal.aborted).toBe(false);
  expect(runtime.available("example.slow")).toBe(true);
  await runtime.close();
});

it("boots and closes an empty composition without constructing business services", async () => {
  const storage = vi.fn(async () => "storage");
  const runtime = new PluginRuntime([], () => true, storage);
  await runtime.reconcile(new Set());
  expect(runtime.list()).toEqual([]);
  expect(storage).not.toHaveBeenCalled();
  await runtime.close();
  await runtime.reconcile(new Set());
  expect(storage).not.toHaveBeenCalled();
});

it("rejects a mixed service and package cycle before loading either member", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  const loadA = vi.fn(async () => ({ activate: async () => ({}) }));
  const loadB = vi.fn(async () => ({ activate: async () => ({}) }));
  const loadUnrelated = vi.fn(async () => ({ activate: async () => ({}) }));
  const contract = { contract: "example.api", apiVersion: 1 };
  runtime.add({
    manifest: {
      ...manifest("example.a"),
      dependencies: [{ id: "example.b", version: "1" }],
      provides: { "example.a.api": contract },
    },
    load: loadA,
  });
  runtime.add({
    manifest: {
      ...manifest("example.b"),
      consumes: { api: { ...contract, autoBind: true } },
    },
    load: loadB,
  });
  runtime.add({ manifest: manifest("example.unrelated"), load: loadUnrelated });
  await runtime.reconcile(
    new Set(["example.a", "example.b", "example.unrelated"]),
  );
  expect(loadA).not.toHaveBeenCalled();
  expect(loadB).not.toHaveBeenCalled();
  expect(loadUnrelated).toHaveBeenCalledOnce();
  expect(
    runtime.dependencyPlan().issues.some((issue) => issue.code === "CYCLE"),
  ).toBe(true);
  expect(runtime.available("example.unrelated")).toBe(true);
  await runtime.close();
});
