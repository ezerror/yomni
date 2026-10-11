import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { scanPluginDirectories } from "../apps/desktop/src/main/plugins/plugin-directory";
import {
  decodePackage,
  digest,
} from "../apps/desktop/src/main/plugins/plugin-package";
import {
  readBundledPluginLock,
  unpackBundledPlugins,
} from "../apps/desktop/src/main/plugins/bundled-plugin-packages";

const packageRoot = resolve("core/plugin-packages");

describe("bundled .moderax packaging", () => {
  it("ships runtime resources with locked identities and no source workspaces", async () => {
    const lock = await readBundledPluginLock(packageRoot);
    expect(lock.plugins.length).toBeGreaterThanOrEqual(10);
    for (const item of lock.plugins) {
      const bytes = await readFile(join(packageRoot, item.package));
      expect(digest(bytes), item.id).toBe(item.sha256);
      const value = decodePackage(bytes);
      expect(value.manifest.id).toBe(item.id);
      expect(value.manifest.version).toBe(item.version);
      expect(value.files[value.manifest.main]).toBeDefined();
      expect(
        Object.keys(value.files).filter(
          (path) =>
            /^(src|tests|vendor|node_modules)\//.test(path) ||
            path === "package.json",
        ),
      ).toEqual([]);
    }
  });

  it("loads a packaged plugin outside the checkout with its tools and panel intact", async () => {
    const destination = await mkdtemp(join(tmpdir(), "modera-moderax-memory-"));
    try {
      const unpacked = await unpackBundledPlugins(
        packageRoot,
        destination,
        "0.1.0",
        ["modera.memory"],
      );
      const scan = await scanPluginDirectories([unpacked]);
      expect(scan.errors).toEqual([]);
      expect(scan.sources).toHaveLength(1);
      const source = scan.sources[0]!;
      const escape = relative(resolve(".."), source.resourcePath!);
      expect(escape.startsWith("..") || isAbsolute(escape)).toBe(true);
      const module = await source.load();
      try {
        const contribution = await module.activate({
          pluginId: source.manifest.id,
          resourcePath: source.resourcePath!,
          storagePath: join(destination, "storage"),
          grantedPermissions: new Set(source.manifest.permissions),
          signal: new AbortController().signal,
        });
        expect(contribution?.tools?.map((tool) => tool.definition.id)).toEqual(
          source.manifest.tools?.map((tool) => tool.id),
        );
        const panel = await source.readFrontend!("settings", "settings.html");
        expect(panel.mime).toBe("text/html");
        expect(new TextDecoder().decode(panel.body)).toContain("<");
      } finally {
        await module.deactivate?.();
      }
    } finally {
      await rm(destination, { recursive: true, force: true });
    }
  }, 120_000);

  it("scans all delivered packages and reads every declared frontend", async () => {
    const destination = await mkdtemp(join(tmpdir(), "modera-moderax-all-"));
    try {
      const unpacked = await unpackBundledPlugins(
        packageRoot,
        destination,
        "0.1.0",
      );
      const lock = await readBundledPluginLock(packageRoot);
      const scan = await scanPluginDirectories([unpacked]);
      expect(scan.errors).toEqual([]);
      expect(scan.sources).toHaveLength(lock.plugins.length);
      for (const source of scan.sources) {
        expect(typeof (await source.load()).activate, source.manifest.id).toBe(
          "function",
        );
        for (const [name, definition] of Object.entries(
          source.manifest.frontends ?? {},
        )) {
          const asset = await source.readFrontend!(name, definition.entry);
          expect(
            asset.body.length,
            `${source.manifest.id}:${name}`,
          ).toBeGreaterThan(0);
        }
      }
    } finally {
      await rm(destination, { recursive: true, force: true });
    }
  }, 120_000);
});
