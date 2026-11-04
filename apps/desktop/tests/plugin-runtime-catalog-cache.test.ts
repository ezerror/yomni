import { describe, expect, it, vi } from "vitest";
import type {
  PluginCatalogApi,
  PluginContext,
  PluginManifest,
  PluginModule,
} from "@anypal/contracts";
import {
  PluginRuntime,
  parsePluginManifest,
  type PluginSource,
} from "@anypal/plugin-host";

function source(
  id: string,
  module: PluginModule = { activate: async () => {} },
  overrides: Partial<PluginManifest> = {},
): PluginSource {
  return {
    manifest: parsePluginManifest({
      id,
      name: id,
      version: "1",
      apiVersion: 1,
      main: "embedded",
      permissions: [],
      declarations: {},
      ...overrides,
    }),
    load: async () => module,
  };
}

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const permission = {
  id: "example.grants.read",
  title: "Read",
  description: "Read test data",
  scope: "global" as const,
};

describe("runtime catalog and admission reuse", () => {
  it("marks view invalidation and real task progress as content without replacing declarations", async () => {
    vi.useFakeTimers();
    const changed = vi.fn();
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "storage",
      changed,
    );
    let context!: PluginContext;
    runtime.add(
      source("example.worker", {
        activate: async (host) => {
          context = host;
        },
      }),
    );
    try {
      await runtime.reconcile(new Set(["example.worker"]));
      const revision = context.catalog!.revision;
      context.invalidateUi!("session");
      expect(changed).toHaveBeenLastCalledWith({
        kind: "content",
        owner: "example.worker",
        sessionId: "session",
      });
      const release = gate();
      const task = runtime.tasks.start({
        owner: "example.worker",
        title: "Work",
        binding: { sessionId: "session" },
        scope: "session",
        signal: context.signal,
        run: async (task) => {
          task.update({ completed: 1 });
          await release.promise;
        },
      });
      await Promise.resolve();
      changed.mockClear();
      await vi.advanceTimersByTimeAsync(100);
      expect(changed).toHaveBeenCalledExactlyOnceWith({
        kind: "content",
        owner: "example.worker",
      });
      release.resolve();
      await runtime.tasks.result(task);
      expect(context.catalog!.revision).toBe(revision);
    } finally {
      await runtime.close();
      vi.useRealTimers();
    }
  });
  it("reuses immutable metadata while reflecting enablement, demand and replacement immediately", async () => {
    const disabled = new Set<string>();
    const host = new PluginRuntime(
      [],
      (id) => !disabled.has(id),
      async () => "storage",
    );
    let catalog!: PluginCatalogApi;
    host.add(
      source("example.reader", {
        activate: async (context) => {
          catalog = context.catalog!;
        },
      }),
    );
    host.add(source("example.target"));
    const wanted = new Set(["example.reader", "example.target"]);
    try {
      await host.reconcile(wanted, {}, new Set(["example.reader"]));
      const initial = catalog.list();
      const deferred = catalog.list("example.target");
      const manifest = deferred[0]!.manifest;
      const clone = vi.spyOn(globalThis, "structuredClone");
      try {
        for (let index = 0; index < 20; index++) {
          expect(catalog.list()).toBe(initial);
          expect(catalog.list("example.target")).toBe(deferred);
        }
        expect(clone).not.toHaveBeenCalled();
      } finally {
        clone.mockRestore();
      }
      expect(Object.isFrozen(manifest)).toBe(true);
      expect(() => {
        (manifest as { name: string }).name = "changed";
      }).toThrow();
      disabled.add("example.target");
      expect(catalog.list("example.target")[0]).toMatchObject({
        enabled: false,
        demandable: false,
      });
      expect(deferred[0]).toMatchObject({ enabled: true, demandable: true });
      disabled.clear();
      await host.demand("example.target");
      const active = catalog.list("example.target")[0]!;
      expect(active.available).toBe(true);
      expect(active.manifest).toBe(manifest);
      expect(active.generation).toBeGreaterThan(deferred[0]!.generation);
      await host.remove("example.target");
      expect(catalog.list("example.target")).toEqual([]);
      const revision = catalog.revision!;
      host.add(source("example.target", undefined, { name: "Replacement" }));
      expect(catalog.revision).toBeGreaterThan(revision);
      const replacement = catalog.list("example.target")[0]!;
      expect(replacement.manifest.name).toBe("Replacement");
      expect(replacement.manifest).not.toBe(manifest);
      expect(active.manifest.name).toBe("example.target");
    } finally {
      await host.close();
    }
  });

  it("checks each relevant dependency once on repeated reads and observes callback revocation before reconcile", async () => {
    const disabled = new Set<string>();
    const unavailable = new Set<string>();
    const enabled = vi.fn((id: string) => !disabled.has(id));
    const host = new PluginRuntime(
      [{ available: (id) => !unavailable.has(id) }],
      enabled,
      async () => "storage",
    );
    const ids = ["example.base"];
    host.add(source(ids[0]!));
    let dependencies = [ids[0]!];
    for (let level = 0; level < 4; level++) {
      const current = [`example.left${level}`, `example.right${level}`];
      for (const id of current) {
        ids.push(id);
        host.add(
          source(id, undefined, {
            dependencies: dependencies.map((id) => ({ id, version: "1" })),
          }),
        );
      }
      dependencies = current;
    }
    const root = "example.root";
    ids.push(root);
    host.add(
      source(root, undefined, {
        dependencies: dependencies.map((id) => ({ id, version: "1" })),
      }),
    );
    try {
      await host.reconcile(new Set(ids));
      expect(host.available(root)).toBe(true);
      enabled.mockClear();
      for (let index = 0; index < 20; index++)
        expect(host.available(root)).toBe(true);
      for (const id of ids)
        expect(
          enabled.mock.calls.filter(([owner]) => owner === id),
        ).toHaveLength(20);
      disabled.add("example.base");
      expect(host.available(root)).toBe(false);
      disabled.clear();
      expect(host.available(root)).toBe(true);
      unavailable.add("example.left0");
      expect(host.available(root)).toBe(false);
      unavailable.clear();
      expect(host.available(root)).toBe(true);
      expect(host.canDemand(root)).toBe(true);
      enabled.mockClear();
      for (let index = 0; index < 20; index++)
        expect(host.canDemand(root)).toBe(true);
      for (const id of ids)
        expect(
          enabled.mock.calls.filter(([owner]) => owner === id),
        ).toHaveLength(20);
    } finally {
      await host.close();
    }
  });

  it("invalidates warmed grants when the permission registration is withdrawn", async () => {
    const host = new PluginRuntime(
      [],
      () => true,
      async () => "storage",
    );
    let client!: PluginContext;
    const called = vi.fn(async () => "ready");
    let withdraw!: () => void;
    const define = host.permissions.define.bind(host.permissions);
    const registration = vi
      .spyOn(host.permissions, "define")
      .mockImplementation((owner, definitions) => {
        const dispose = define(owner, definitions);
        if (owner === "example.grants") withdraw = dispose;
        return dispose;
      });
    host.add(
      source(
        "example.grants",
        {
          activate: async () => ({
            permissions: [permission],
            services: {
              "example.grants.data": {
                contract: "example.data",
                apiVersion: 1,
                methods: {
                  read: { requiredPermissions: [permission.id], call: called },
                },
              },
            },
          }),
        },
        {
          permissions: [permission.id],
          provides: {
            "example.grants.data": { contract: "example.data", apiVersion: 1 },
          },
          declarations: { provides: { permissions: [permission] } },
        },
      ),
    );
    host.add(
      source(
        "example.consumer",
        {
          activate: async (context) => {
            client = context;
          },
        },
        {
          permissions: [permission.id],
          consumes: {
            data: { contract: "example.data", apiVersion: 1, autoBind: true },
          },
        },
      ),
    );
    try {
      await host.reconcile(new Set(["example.grants", "example.consumer"]));
      expect(client.grantedPermissions.has(permission.id)).toBe(true);
      await expect(client.services!.data!.call("read", {})).resolves.toBe(
        "ready",
      );
      withdraw();
      expect(host.available("example.consumer")).toBe(false);
      expect(client.grantedPermissions.has(permission.id)).toBe(false);
      await expect(client.services!.data!.call("read", {})).rejects.toThrow();
      expect(called).toHaveBeenCalledOnce();
    } finally {
      await host.close();
      registration.mockRestore();
    }
  });

  it("evaluates an optional grant provider's own required graph without creating a consumer cycle", async () => {
    const disabled = new Set<string>();
    const host = new PluginRuntime(
      [],
      (id) => !disabled.has(id),
      async () => "storage",
    );
    let client!: PluginContext;
    host.add(
      source(
        "example.consumer",
        {
          activate: async (context) => {
            client = context;
          },
        },
        { permissions: [permission.id], optionalPermissions: [permission.id] },
      ),
    );
    host.add(
      source(
        "example.grants",
        { activate: async () => ({ permissions: [permission] }) },
        {
          permissions: [permission.id],
          dependencies: [{ id: "example.consumer", version: "1" }],
          declarations: { provides: { permissions: [permission] } },
        },
      ),
    );
    try {
      await host.reconcile(new Set(["example.consumer", "example.grants"]));
      for (let index = 0; index < 3; index++) {
        expect(host.available("example.grants")).toBe(true);
        expect(client.grantedPermissions.has(permission.id)).toBe(true);
      }
      disabled.add("example.grants");
      expect(host.available("example.consumer")).toBe(true);
      expect(client.grantedPermissions.has(permission.id)).toBe(false);
      disabled.clear();
      expect(client.grantedPermissions.has(permission.id)).toBe(true);
    } finally {
      await host.close();
    }
  });

  it("keeps finalizer grants separate from ordinary reads while the provider drains", async () => {
    const host = new PluginRuntime(
      [],
      () => true,
      async () => "storage",
    );
    const entered = gate();
    const release = gate();
    let client!: PluginContext;
    let finalizerGrant = false;
    host.add(
      source(
        "example.grants",
        {
          activate: async (context) => {
            context.lifetime.finalize(async () => {
              finalizerGrant = context.grantedPermissions.has(permission.id);
              entered.resolve();
              await release.promise;
            });
            return { permissions: [permission] };
          },
        },
        {
          permissions: [permission.id],
          declarations: { provides: { permissions: [permission] } },
        },
      ),
    );
    host.add(
      source(
        "example.consumer",
        {
          activate: async (context) => {
            client = context;
          },
        },
        { permissions: [permission.id], optionalPermissions: [permission.id] },
      ),
    );
    try {
      await host.reconcile(new Set(["example.grants", "example.consumer"]));
      expect(client.grantedPermissions.has(permission.id)).toBe(true);
      const stopping = host.reconcile(new Set(["example.consumer"]));
      await entered.promise;
      expect(finalizerGrant).toBe(true);
      expect(host.available("example.grants")).toBe(false);
      expect(client.grantedPermissions.has(permission.id)).toBe(false);
      release.resolve();
      await stopping;
    } finally {
      release.resolve();
      await host.close();
    }
  });
});
