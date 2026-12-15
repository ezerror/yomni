import { expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { PluginCatalogApi } from "@yomni/contracts";

it("provides an empty substrate and lists disabled or deferred declarations without loading their code", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  expect(runtime.list()).toEqual([]);
  await runtime.reconcile(new Set());
  let catalog!: PluginCatalogApi;
  const load = vi.fn(async () => ({
    activate: async () => ({
      services: {
        "example.deferred.data": {
          contract: "example.data",
          apiVersion: 1,
          methods: { read: { call: async () => [] } },
        },
      },
    }),
  }));
  runtime.add({
    trustedBundled: true,
    manifest: parsePluginManifest({
      id: "example.reader",
      name: "Reader",
      apiVersion: 1,
      version: "1",
      main: "embedded",
      permissions: [],
      declarations: {},
    }),
    load: async () => ({
      activate: async (context) => {
        catalog = context.catalog!;
      },
    }),
  });
  for (const id of ["example.deferred", "example.disabled"])
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: id,
        apiVersion: 1,
        version: "1",
        main: "embedded",
        permissions: [],
        declarations: {},
        provides: {
          [id + ".data"]: { contract: "example.data", apiVersion: 1 },
        },
      }),
      load,
    });
  const wanted = new Set(["example.reader", "example.deferred"]);
  await runtime.reconcile(wanted, {}, new Set(["example.reader"]));
  const rows = catalog.list();
  expect(catalog.list("example.reader")[0]?.trustedBundled).toBe(true);
  expect(catalog.list("example.deferred")[0]?.trustedBundled).toBeUndefined();
  expect(catalog.list("example.deferred")).toEqual(
    rows.filter((row) => row.manifest.id === "example.deferred"),
  );
  expect(catalog.list("example.missing")).toEqual([]);
  expect(
    rows.find((row) => row.manifest.id === "example.deferred"),
  ).toMatchObject({
    enabled: true,
    demandable: true,
    available: false,
    state: "inactive",
  });
  expect(
    rows.find((row) => row.manifest.id === "example.disabled"),
  ).toMatchObject({ enabled: false, demandable: false, available: false });
  expect(load).not.toHaveBeenCalled();
  expect(() => {
    (rows[0]!.manifest as { name: string }).name = "forged";
  }).toThrow();
  expect(() => {
    (rows as unknown[]).pop();
  }).toThrow();
  const changes = catalog.changes();
  const next = changes.next();
  await runtime.demand("example.deferred");
  expect((await next).done).toBe(false);
  expect(load).toHaveBeenCalledOnce();
  expect(catalog.list("example.deferred")[0]!.available).toBe(true);
  expect(catalog.list("example.deferred")[0]!.generation).toBeGreaterThan(
    rows.find((row) => row.manifest.id === "example.deferred")!.generation,
  );
  await changes.return!();
  const oldCatalog = catalog;
  const revoked = catalog.changes();
  const cancelled = expect(revoked.next()).rejects.toThrow(
    "PLUGIN_DEACTIVATED",
  );
  await runtime.close();
  await cancelled;
  expect(() => catalog.list()).toThrow("PLUGIN_DEACTIVATED");
  await runtime.reconcile(wanted, {}, new Set(["example.reader"]));
  // An old API cannot be revived merely by reactivating the same plugin ID.
  expect(() => oldCatalog.list()).toThrow("PLUGIN_DEACTIVATED");
  await runtime.close();
});
