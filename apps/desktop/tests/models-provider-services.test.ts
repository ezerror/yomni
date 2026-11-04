import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginRuntime } from "@anypal/plugin-host";
import { builtPlugin } from "./built-plugin";

it("connects the built Models settings owner to CLI and account providers across provider disable and restore", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pal-model-services-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(directory, id),
  );
  const selected = new Set([
    "pal.models",
    "pal.model-cli",
    "pal.model-accounts",
  ]);
  try {
    for (const id of selected) runtime.add((await builtPlugin(id)).source);
    await runtime.reconcile(selected);
    expect(
      runtime.list().map(({ manifest, state, error }) => ({
        id: manifest.id,
        state,
        error,
      })),
    ).toEqual([
      { id: "pal.models", state: "active", error: undefined },
      { id: "pal.model-cli", state: "active", error: undefined },
      { id: "pal.model-accounts", state: "active", error: undefined },
    ]);
    const connections = () =>
      runtime.serviceHandle("pal.models", "connections");
    const accounts = () => runtime.serviceHandle("pal.models", "accounts");
    const originalConnections = connections();
    const originalAccounts = accounts();
    const adapters = await originalConnections.call("adapters", {});
    const vendors = await originalAccounts.call("list", {});
    expect(adapters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: expect.any(String) }),
      ]),
    );
    expect(await originalConnections.call("list", {})).toEqual([]);
    expect(vendors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: expect.any(String) }),
      ]),
    );
    expect(
      runtime.serviceHandle("pal.models", "connectionOperations"),
    ).toBeDefined();
    expect(
      runtime.serviceHandle("pal.models", "accountOperations"),
    ).toBeDefined();
    expect(runtime.serviceHandle("pal.models", "accountLogin")).toBeDefined();

    await runtime.reconcile(new Set(["pal.models"]));
    expect(runtime.available("pal.models")).toBe(true);
    await expect(originalConnections.call("list", {})).rejects.toThrow();
    await expect(originalAccounts.call("list", {})).rejects.toThrow();

    await runtime.reconcile(selected);
    expect(await connections().call("adapters", {})).toEqual(adapters);
    expect(await accounts().call("list", {})).toEqual(vendors);
    await expect(originalConnections.call("list", {})).rejects.toThrow();
    await expect(originalAccounts.call("list", {})).rejects.toThrow();
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
