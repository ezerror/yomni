import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { ResourceLifetime } from "@yomni/plugin-host";
import { expect, it } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { activateCommandPlugin } from "./command-plugin-fixture";
import { validateDeclarations } from "../../../packages/plugin-host/src/declarations";
import { unpackBundledPlugins } from "../src/main/plugins/bundled-plugin-packages";
import { inventoryRuntime } from "../../../tools/bundled-plugins.mjs";

it("loads the built computer plugin and dispatches tools through the actual host command registry", async () => {
  const storagePath = await mkdtemp(join(tmpdir(), "yomni-computer-plugin-"));
  const lifetime = new AbortController();
  const source = await localPluginSource(resolve("../../plugins/computer-use"));
  const module = await source.load();
  try {
    const provider = await toolProviderFixture(
      (context) => activateCommandPlugin(module, context),
      {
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
      },
      source.manifest,
    );
    const contributions = provider.contributions;
    expect(() =>
      validateDeclarations(source.manifest, contributions),
    ).not.toThrow();
    expect(source.manifest.workspaceTargets).toEqual(["local"]);
    const context = {
      sessionId: "test",
      runId: "test",
      signal: lifetime.signal,
    };
    expect(
      (await provider.catalog(context)).definitions.map((tool) => tool.id),
    ).toEqual([
      "computer_status",
      "computer_tools",
      "computer_observe",
      "computer_action",
      "computer_release",
    ]);
    expect(await provider.invoke("computer_status", {}, context)).toMatchObject(
      {
        paused: false,
        requiredVersion: "0.38.0",
        connections: 0,
      },
    );
    expect(await provider.invoke("computer_release", {}, context)).toEqual({
      released: true,
    });
    expect(contributions!.settings!.commands).toContain(
      "yomni.computer-use.stop",
    );
    expect(
      source.manifest.declarations?.provides?.commands?.find(
        (c) => c.id === "yomni.computer-use.resume",
      )?.visibility,
    ).toBe("private");
  } finally {
    lifetime.abort();
    await module.deactivate?.();
    await rm(storagePath, { recursive: true, force: true });
  }
});

it("loads the immutable offline computer-use package with its own dependency graph", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-computer-offline-"));
  const lock = JSON.parse(
    await readFile(resolve("plugin-packages/lock.json"), "utf8"),
  );
  try {
    const directory = await unpackBundledPlugins(
      resolve("plugin-packages"),
      root,
      "0.1.2",
      ["yomni.computer-use"],
      inventoryRuntime(lock),
    );
    const source = await localPluginSource(join(directory, "computer-use"));
    const module = await source.load();
    const lifetime = new AbortController();
    try {
      const provider = await toolProviderFixture(
        (context) => activateCommandPlugin(module, context),
        {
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
        },
        source.manifest,
      );
      const contributions = provider.contributions;
      expect(() =>
        validateDeclarations(source.manifest, contributions),
      ).not.toThrow();
      expect(
        (
          await provider.catalog({
            sessionId: "s",
            runId: "r",
            signal: lifetime.signal,
          })
        ).definitions.map((tool) => tool.id),
      ).toContain("computer_action");
    } finally {
      lifetime.abort();
      await module.deactivate?.();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
