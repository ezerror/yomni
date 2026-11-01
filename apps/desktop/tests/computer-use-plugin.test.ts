import { ResourceLifetime } from "@anypal/plugin-host";
import { expect, it } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { activateCommandPlugin } from "./command-plugin-fixture";
import { HOST_TOOL_PERMISSIONS } from "../src/main/tools/host-tool-permissions";
import { validateDeclarations } from "../../../packages/plugin-host/src/declarations";
import { unpackBundledPlugins } from "../src/main/plugins/bundled-plugin-packages";
import { inventoryRuntime } from "../../../tools/bundled-plugins.mjs";

it("loads the built computer plugin and dispatches tools through the actual host command registry", async () => {
  const storagePath = await mkdtemp(join(tmpdir(), "pal-computer-plugin-"));
  const lifetime = new AbortController();
  const source = await localPluginSource(resolve("../../plugins/computer-use"));
  const module = await source.load();
  try {
    const contributions = await activateCommandPlugin(module, {
      lifetime: new ResourceLifetime(),
      pluginId: source.manifest.id,
      storagePath,
      signal: lifetime.signal,
      grantedPermissions: new Set(source.manifest.permissions),
      config: {
        read: async () => ({
          revision: 1,
          values: { driverPath: "" },
          overrides: {},
          inherited: {},
          sources: {},
        }),
      },
    });
    expect(() =>
      validateDeclarations(source.manifest, contributions),
    ).not.toThrow();
    expect(source.manifest.workspaceTargets).toEqual(["local"]);
    for (const tool of contributions!.tools!)
      for (const permission of tool.definition.requiredPermissions)
        expect(HOST_TOOL_PERMISSIONS.has(permission)).toBe(true);
    const context = {
      sessionId: "test",
      runId: "test",
      signal: lifetime.signal,
    };
    const tools = new Map(
      contributions!.tools!.map((tool) => [tool.definition.id, tool]),
    );
    expect([...tools.keys()]).toEqual([
      "computer_status",
      "computer_tools",
      "computer_observe",
      "computer_action",
      "computer_release",
    ]);
    expect(
      await tools.get("computer_status")!.execute({}, context),
    ).toMatchObject({
      paused: false,
      requiredVersion: "0.38.0",
      connections: 0,
    });
    expect(await tools.get("computer_release")!.execute({}, context)).toEqual({
      released: true,
    });
    expect(contributions!.settings!.commands).toContain(
      "pal.computer-use.stop",
    );
    expect(
      source.manifest.declarations?.provides?.commands?.find(
        (c) => c.id === "pal.computer-use.resume",
      )?.visibility,
    ).toBe("private");
  } finally {
    lifetime.abort();
    await module.deactivate?.();
    await rm(storagePath, { recursive: true, force: true });
  }
});

it("loads the immutable offline computer-use package with its own dependency graph", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-computer-offline-"));
  const lock = JSON.parse(
    await readFile(resolve("plugin-packages/lock.json"), "utf8"),
  );
  try {
    const directory = await unpackBundledPlugins(
      resolve("plugin-packages"),
      root,
      "0.1.2",
      ["pal.computer-use"],
      inventoryRuntime(lock),
    );
    const source = await localPluginSource(join(directory, "computer-use"));
    const module = await source.load();
    const lifetime = new AbortController();
    try {
      const contributions = await activateCommandPlugin(module, {
        lifetime: new ResourceLifetime(),
        pluginId: source.manifest.id,
        storagePath: join(root, "storage"),
        signal: lifetime.signal,
        grantedPermissions: new Set(source.manifest.permissions),
        config: {
          read: async () => ({
            revision: 1,
            values: {},
            overrides: {},
            inherited: {},
            sources: {},
          }),
        },
      });
      expect(() =>
        validateDeclarations(source.manifest, contributions),
      ).not.toThrow();
      expect(contributions!.tools!.map((tool) => tool.definition.id)).toContain(
        "computer_action",
      );
    } finally {
      lifetime.abort();
      await module.deactivate?.();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
