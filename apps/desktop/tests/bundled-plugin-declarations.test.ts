import { expect, it } from "vitest";
import type { PluginManifest } from "@yomni/contracts/plugin";
import { parse } from "yaml";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  readBundledPluginLock,
  unpackBundledPlugins,
} from "../src/main/plugins/bundled-plugin-packages";
import { inspectPluginPackage } from "../src/main/plugins/packages/inspect-package";
import { inventoryRuntime } from "../../../tools/bundled-plugins.mjs";

interface DefaultProfile {
  plugins?: Record<string, { enabled: boolean }>;
  services?: Record<
    string,
    Record<string, { provider: string; service: string }>
  >;
}

// Full default activation is exercised against source and locked packages in
// desktop/plugin-platform.e2e.mjs. Headless metadata/demand/disposal coverage
// lives in plugins/agent-tools/tests/agent-tools.test.ts and scoped prompt
// collection/provider shutdown in agent-support-owner.test.ts.
it("ships declared locked plugins, complete first-run selections and no excluded artifacts", async () => {
  const packageRoot = resolve("plugin-packages");
  const lock = await readBundledPluginLock(packageRoot);
  const profiles = (
    parse(await readFile(resolve("config/default.yml"), "utf8")) as {
      profiles: Record<string, DefaultProfile>;
    }
  ).profiles;
  const defaults = profiles.default!;
  const selected = Object.keys(defaults.plugins ?? {});
  const excluded = ["yomni.boot-animation", "yomni.kanban", "yomni.thoughtdag"];
  const official = JSON.parse(
    await readFile("config/official-plugins.json", "utf8"),
  ) as { plugins: { id: string }[] };
  const market = JSON.parse(await readFile("market-source.json", "utf8")) as {
    packages: string[];
  };

  expect(selected.length).toBeGreaterThan(0);
  expect(lock.plugins.every((plugin) => plugin.id.startsWith("yomni."))).toBe(
    true,
  );
  expect((await readdir(packageRoot)).sort()).toEqual(
    ["lock.json", ...lock.plugins.map((plugin) => plugin.package)].sort(),
  );
  for (const id of excluded) {
    expect(
      lock.plugins.some((plugin) => plugin.id === id),
      id,
    ).toBe(false);
    expect(selected, id).not.toContain(id);
    expect(
      official.plugins.some((plugin) => plugin.id === id),
      id,
    ).toBe(false);
    expect(market.packages, id).not.toContain(
      "@yomni/plugin-" + id.slice("yomni.".length),
    );
  }
  for (const [profile, configuration] of Object.entries(profiles))
    for (const [id, value] of Object.entries(configuration.plugins ?? {})) {
      expect(
        lock.plugins.some((plugin) => plugin.id === id),
        `${profile}: ${id}`,
      ).toBe(true);
      expect(typeof value.enabled, `${profile}: ${id}`).toBe("boolean");
    }

  const host = JSON.parse(await readFile("package.json", "utf8")) as {
    version: string;
  };
  // Read-only package inspection uses the lock's target ABI, never evaluates an
  // entry point, and shares the normal verified installation cache.
  const unpacked = await unpackBundledPlugins(
    packageRoot,
    resolve("artifacts/bundled-plugins"),
    host.version,
    undefined,
    inventoryRuntime(lock),
  );
  const manifests = new Map<string, PluginManifest>();
  for (const plugin of lock.plugins) {
    const inspected = await inspectPluginPackage(
      join(unpacked, plugin.directory),
    );
    expect(inspected.package.name, plugin.id).toBe(plugin.packageName);
    expect(inspected.manifest.id, plugin.id).toBe(plugin.id);
    expect(inspected.manifest.version, plugin.id).toBe(plugin.version);
    expect(inspected.manifest.declarations, plugin.id).toBeDefined();
    manifests.set(plugin.id, inspected.manifest);
  }
  for (const [consumer, aliases] of Object.entries(defaults.services ?? {}))
    for (const [alias, binding] of Object.entries(aliases)) {
      expect(
        defaults.plugins?.[binding.provider]?.enabled,
        `${consumer}.${alias}`,
      ).toBe(true);
      expect(
        manifests.get(binding.provider)?.provides?.[binding.service],
        `${consumer}.${alias}`,
      ).toBeDefined();
    }
}, 180_000);
