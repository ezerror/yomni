import { describe, expect, it } from "vitest";
import { readFile, mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, relative, isAbsolute } from "node:path";
import {
  readBundledPluginLock,
  unpackBundledPlugins,
} from "../apps/desktop/src/main/plugins/bundled-plugin-packages";
import { inspectPluginPackage } from "../apps/desktop/src/main/plugins/packages/inspect-package";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";
import { inventoryRuntime } from "../../../tools/bundled-plugins.mjs";
const packageRoot = resolve("core/plugin-packages");
const lock = await readBundledPluginLock(packageRoot);
describe("complete offline npm delivery", () => {
  it("ships only the artifacts selected by one lock", async () => {
    expect(lock.format).toBe(2);
    expect(lock.plugins.length).toBeGreaterThan(0);
    const files = await readdir(packageRoot);
    expect(files.sort()).toEqual(
      ["lock.json", ...lock.plugins.map((item) => item.package)].sort(),
    );
    for (const item of lock.plugins) {
      expect(item.package).toMatch(/\.pal\.tgz$/);
      expect(item.packageName).toBeTruthy();
    }
  });
  it("verifies target resources without source workspaces or npm downloads", async () => {
    const root = await mkdtemp(join(tmpdir(), "pal-offline-packaging-"));
    try {
      const directory = await unpackBundledPlugins(
        packageRoot,
        root,
        "0.1.2",
        undefined,
        inventoryRuntime(lock),
      );
      for (const entry of lock.plugins) {
        const plugin = join(directory, entry.directory);
        const inspected = await inspectPluginPackage(plugin);
        expect(inspected.package.pal.id).toBe(entry.id);
        expect(inspected.package.version).toBe(entry.version);
        expect(await readdir(plugin)).not.toContain("src");
      }
    } finally {
      const checked = relative(tmpdir(), root);
      if (!checked || checked.startsWith("..") || isAbsolute(checked))
        throw new Error("Unsafe cleanup");
      await rm(root, { recursive: true, force: true });
    }
  }, 180_000);
  it.runIf(
    process.platform === lock.plugins[0]!.platform &&
      process.arch === lock.plugins[0]!.arch &&
      process.versions.modules === lock.plugins[0]!.modules,
  )(
    "loads search from its own offline dependency graph in the target runtime",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "pal-search-offline-"));
      try {
        const directory = await unpackBundledPlugins(
          packageRoot,
          root,
          "0.1.2",
          ["pal.search"],
        );
        const source = await localPluginSource(join(directory, "search"));
        expect(typeof (await source.load()).activate).toBe("function");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
