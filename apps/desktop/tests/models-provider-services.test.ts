import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginRuntime } from "@yomni/plugin-host";
import { builtPlugin } from "./built-plugin";

it("connects the built Models settings owner to CLI and account providers across provider disable and restore", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-model-services-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(directory, id),
  );
  const selected = new Set([
    "yomni.models",
    "yomni.conversations",
    "yomni.model-cli",
    "yomni.model-accounts",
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
      { id: "yomni.models", state: "active", error: undefined },
      { id: "yomni.conversations", state: "active", error: undefined },
      { id: "yomni.model-cli", state: "active", error: undefined },
      { id: "yomni.model-accounts", state: "active", error: undefined },
    ]);
    const connections = () =>
      runtime.serviceHandle("yomni.models", "connections");
    const accounts = () => runtime.serviceHandle("yomni.models", "accounts");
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
      runtime.serviceHandle("yomni.models", "connectionOperations"),
    ).toBeDefined();
    expect(
      runtime.serviceHandle("yomni.models", "accountOperations"),
    ).toBeDefined();
    expect(runtime.serviceHandle("yomni.models", "accountLogin")).toBeDefined();

    await runtime.reconcile(new Set(["yomni.models"]));
    expect(runtime.available("yomni.models")).toBe(true);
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
