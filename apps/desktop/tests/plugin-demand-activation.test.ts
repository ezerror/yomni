import { expect, it, vi } from "vitest";
import { parsePluginManifest, PluginRuntime } from "@anypal/plugin-host";
import type {
  PluginContext,
  PluginManifest,
  PluginModule,
  ServiceHandle,
} from "@anypal/contracts/plugin";

const records = { contract: "example.records", apiVersion: 1 } as const;
const suggestions = { contract: "example.suggestions", apiVersion: 1 } as const;
const empty = () => new Set<string>();
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function harness(enabled: (id: string) => boolean = () => true) {
  const storage = vi.fn(async (_id: string) => "fixture-storage");
  const runtime = new PluginRuntime([], enabled, storage);
  const add = (
    id: string,
    manifest: Partial<PluginManifest> = {},
    module: PluginModule = { activate: async () => {} },
  ) => {
    const load = vi.fn(async () => module);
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
      load,
    });
    return load;
  };
  return { runtime, storage, add };
}

it("keeps selected plugin metadata available without loading code or opening storage for an empty startup", async () => {
  const f = harness();
  const load = f.add("example.page");
  await f.runtime.reconcile(new Set(["example.page"]), undefined, empty());
  expect(f.runtime.list()).toEqual([
    expect.objectContaining({
      manifest: expect.objectContaining({ id: "example.page" }),
      state: "inactive",
    }),
  ]);
  expect(f.runtime.dependencyPlan().order).toContain("example.page");
  expect(load).not.toHaveBeenCalled();
  expect(f.storage).not.toHaveBeenCalled();
  await f.runtime.close();
  expect(load).not.toHaveBeenCalled();
  expect(f.storage).not.toHaveBeenCalled();
});

it("demands only the required service and package closure while selected optional providers stay dormant", async () => {
  const f = harness();
  const activated: string[] = [];
  let context!: PluginContext;
  const base = f.add(
    "example.base",
    {},
    {
      activate: async () => {
        activated.push("base");
      },
    },
  );
  const provider = f.add(
    "example.storage",
    {
      dependencies: [{ id: "example.base", version: "1.0.0" }],
      provides: { "example.storage.records": records },
    },
    {
      activate: async () => {
        activated.push("storage");
        return {
          services: {
            "example.storage.records": {
              ...records,
              methods: { read: { call: async () => ({ value: "saved" }) } },
            },
          },
        };
      },
    },
  );
  const optional = f.add(
    "example.optional",
    {
      provides: { "example.optional.suggestions": suggestions },
    },
    {
      activate: async () => ({
        services: {
          "example.optional.suggestions": {
            ...suggestions,
            methods: { list: { call: async () => [] } },
          },
        },
      }),
    },
  );
  const optionalPackage = f.add("example.optional-package");
  f.add(
    "example.page",
    {
      dependencies: [
        { id: "example.optional-package", version: "1.0.0", optional: true },
      ],
      consumes: {
        records: { ...records, autoBind: true },
        suggestions: { ...suggestions, autoBind: true, optional: true },
      },
    },
    {
      activate: async (activation) => {
        context = activation;
        activated.push("page");
      },
    },
  );
  await f.runtime.reconcile(
    new Set([
      "example.base",
      "example.storage",
      "example.optional",
      "example.optional-package",
      "example.page",
    ]),
    undefined,
    empty(),
  );
  await f.runtime.demand("example.page");
  expect(activated).toEqual(["base", "storage", "page"]);
  expect(base).toHaveBeenCalledOnce();
  expect(provider).toHaveBeenCalledOnce();
  expect(optional).not.toHaveBeenCalled();
  expect(optionalPackage).not.toHaveBeenCalled();
  expect(context.services?.suggestions).toBeUndefined();
  await expect(context.services!.records!.call("read", {})).resolves.toEqual({
    value: "saved",
  });
  expect(f.storage.mock.calls.map(([id]) => id)).toEqual([
    "example.base",
    "example.storage",
    "example.page",
  ]);
  await f.runtime.close();
});

it("starts declared startup roots without eagerly activating the remaining selected plugins", async () => {
  const f = harness();
  const root = f.add("example.entry");
  const later = f.add("example.later");
  await f.runtime.reconcile(
    new Set(["example.entry", "example.later"]),
    undefined,
    new Set(["example.entry"]),
  );
  expect(root).toHaveBeenCalledOnce();
  expect(later).not.toHaveBeenCalled();
  expect(f.runtime.available("example.entry")).toBe(true);
  expect(f.runtime.available("example.later")).toBe(false);
  await f.runtime.demand("example.later");
  expect(later).toHaveBeenCalledOnce();
  await f.runtime.close();
});

it("serializes concurrent demands so one selected revision loads and activates once", async () => {
  const f = harness();
  const entered = gate();
  const release = gate();
  const activate = vi.fn(async () => {});
  const load = vi.fn(async () => {
    entered.resolve();
    await release.promise;
    return { activate };
  });
  f.runtime.add({
    manifest: parsePluginManifest({
      id: "example.shared",
      name: "Shared",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [],
      declarations: {},
    }),
    load,
  });
  await f.runtime.reconcile(new Set(["example.shared"]), undefined, empty());
  const first = f.runtime.demand("example.shared");
  const second = f.runtime.demand("example.shared");
  await entered.promise;
  expect(load).toHaveBeenCalledOnce();
  expect(activate).not.toHaveBeenCalled();
  release.resolve();
  await Promise.all([first, second]);
  expect(load).toHaveBeenCalledOnce();
  expect(activate).toHaveBeenCalledOnce();
  expect(f.storage).toHaveBeenCalledOnce();
  expect(f.runtime.available("example.shared")).toBe(true);
  await f.runtime.close();
});

it("rejects demands for missing dependencies and cycles before executing code while an unrelated root remains usable", async () => {
  const f = harness();
  const missing = f.add("example.missing-consumer", {
    dependencies: [{ id: "example.absent", version: "1.0.0" }],
  });
  const first = f.add("example.cycle-a", {
    provides: {
      "example.cycle-a.api": { contract: "example.a", apiVersion: 1 },
    },
    consumes: {
      other: { contract: "example.b", apiVersion: 1, autoBind: true },
    },
  });
  const second = f.add("example.cycle-b", {
    provides: {
      "example.cycle-b.api": { contract: "example.b", apiVersion: 1 },
    },
    consumes: {
      other: { contract: "example.a", apiVersion: 1, autoBind: true },
    },
  });
  const valid = f.add("example.valid");
  await f.runtime.reconcile(
    new Set([
      "example.missing-consumer",
      "example.cycle-a",
      "example.cycle-b",
      "example.valid",
    ]),
    undefined,
    empty(),
  );
  await expect(f.runtime.demand("example.missing-consumer")).rejects.toThrow();
  await expect(f.runtime.demand("example.cycle-a")).rejects.toThrow();
  expect(missing).not.toHaveBeenCalled();
  expect(first).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();
  expect(f.storage).not.toHaveBeenCalled();
  await f.runtime.demand("example.valid");
  expect(valid).toHaveBeenCalledOnce();
  expect(f.runtime.available("example.valid")).toBe(true);
  expect(f.runtime.dependencyPlan().blocked).toEqual(
    new Set(["example.missing-consumer", "example.cycle-a", "example.cycle-b"]),
  );
  await f.runtime.close();
});

it("never enables an unselected installed plugin through a demand", async () => {
  const f = harness();
  const load = f.add("example.unselected");
  await f.runtime.reconcile(empty(), undefined, empty());
  await expect(f.runtime.demand("example.unselected")).rejects.toThrow();
  expect(load).not.toHaveBeenCalled();
  expect(f.storage).not.toHaveBeenCalled();
  expect(f.runtime.available("example.unselected")).toBe(false);
  await f.runtime.close();
});

it("rechecks enablement when a selected plugin is demanded after its grant was withdrawn", async () => {
  let enabled = true;
  const f = harness(() => enabled);
  const load = f.add("example.withdrawn");
  await f.runtime.reconcile(new Set(["example.withdrawn"]), undefined, empty());
  enabled = false;
  await expect(f.runtime.demand("example.withdrawn")).rejects.toThrow();
  expect(load).not.toHaveBeenCalled();
  expect(f.storage).not.toHaveBeenCalled();
  await f.runtime.close();
});

it("does not execute a required provider whose enablement was withdrawn after metadata resolution", async () => {
  let providerEnabled = true;
  const f = harness((id) => id !== "example.storage" || providerEnabled);
  const provider = f.add(
    "example.storage",
    {
      provides: { "example.storage.records": records },
    },
    {
      activate: async () => ({
        services: {
          "example.storage.records": {
            ...records,
            methods: { read: { call: async () => "current" } },
          },
        },
      }),
    },
  );
  const consumer = f.add("example.page", {
    consumes: { records: { ...records, autoBind: true } },
  });
  await f.runtime.reconcile(
    new Set(["example.storage", "example.page"]),
    undefined,
    empty(),
  );
  providerEnabled = false;
  try {
    await expect(f.runtime.demand("example.page")).rejects.toThrow();
    expect(provider).not.toHaveBeenCalled();
    expect(consumer).not.toHaveBeenCalled();
    expect(f.storage).not.toHaveBeenCalled();
  } finally {
    await f.runtime.close();
  }
});

it("orders deselection behind an in-flight demand and tears down the single activated generation", async () => {
  const f = harness();
  const entered = gate();
  const release = gate();
  let context!: PluginContext;
  const deactivate = vi.fn(async () => {});
  const load = f.add(
    "example.queued",
    {},
    {
      activate: async (activation) => {
        context = activation;
        entered.resolve();
        await release.promise;
      },
      deactivate,
    },
  );
  await f.runtime.reconcile(new Set(["example.queued"]), undefined, empty());
  const demand = f.runtime.demand("example.queued");
  await entered.promise;
  const deselect = f.runtime.reconcile(empty(), undefined, empty());
  expect(context.signal.aborted).toBe(false);
  release.resolve();
  await Promise.all([demand, deselect]);
  expect(load).toHaveBeenCalledOnce();
  expect(deactivate).toHaveBeenCalledOnce();
  expect(context.signal.aborted).toBe(true);
  expect(f.runtime.available("example.queued")).toBe(false);
  await expect(f.runtime.demand("example.queued")).rejects.toThrow();
  await f.runtime.close();
});

it("revokes old handles on deselection and refuses a new demand until the plugin is selected again", async () => {
  const f = harness();
  const handles: ServiceHandle[] = [];
  f.add(
    "example.storage",
    { provides: { "example.storage.records": records } },
    {
      activate: async () => ({
        services: {
          "example.storage.records": {
            ...records,
            methods: { read: { call: async () => "current" } },
          },
        },
      }),
    },
  );
  const consumer = f.add(
    "example.page",
    {
      consumes: { records: { ...records, autoBind: true } },
    },
    {
      activate: async (context) => {
        handles.push(context.services!.records!);
      },
    },
  );
  const selected = new Set(["example.storage", "example.page"]);
  await f.runtime.reconcile(selected, undefined, empty());
  await f.runtime.demand("example.page");
  await expect(handles[0]!.call("read", {})).resolves.toBe("current");
  await f.runtime.reconcile(empty(), undefined, empty());
  await expect(handles[0]!.call("read", {})).rejects.toThrow(
    /unavailable|disabled/i,
  );
  await expect(f.runtime.demand("example.page")).rejects.toThrow();
  expect(consumer).toHaveBeenCalledOnce();
  await f.runtime.reconcile(selected, undefined, empty());
  expect(consumer).toHaveBeenCalledOnce();
  await f.runtime.demand("example.page");
  expect(consumer).toHaveBeenCalledTimes(2);
  await expect(handles[1]!.call("read", {})).resolves.toBe("current");
  await expect(handles[0]!.call("read", {})).rejects.toThrow(
    /unavailable|disabled/i,
  );
  await f.runtime.close();
});
