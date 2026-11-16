import { afterEach, expect, it } from "vitest";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginMarketEntry } from "@yomni/contracts";
import { resolveInstallPlan } from "../src/main/plugins/plugin-install-plan";
import { marketSourceSchema } from "../src/main/plugins/packages/npm-catalog";
import { scanInstallationLayout } from "../src/main/plugins/packages/installation-layout";
import { readBundledPluginLock } from "../src/main/plugins/bundled-plugin-packages";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function directory() {
  const root = await mkdtemp(join(tmpdir(), "yomni-package-capacity-"));
  roots.push(root);
  return root;
}

it("keeps every configured package and resolves the complete required dependency closure", () => {
  const entries: PluginMarketEntry[] = Array.from(
    { length: 121 },
    (_, index) => ({
      packageName: `@example/plugin-${index}`,
      registry: "https://registry.example/",
      integrity: "sha512-fixture",
      manifest: {
        id: `example.plugin-${index}`,
        name: `Plugin ${index}`,
        apiVersion: 1,
        version: "1.0.0",
        main: "index.cjs",
        permissions: [],
        declarations: {},
        dependencies: index
          ? []
          : Array.from({ length: 120 }, (_, dependency) => ({
              id: `example.plugin-${dependency + 1}`,
              version: "1.0.0",
            })),
      },
      url: `https://registry.example/plugin-${index}.tgz`,
      sha256: "a".repeat(64),
      bytes: 1,
      minHostVersion: "0.0.0",
      platforms: ["any"],
      notes: "",
    }),
  );
  const source = {
    registry: "https://registry.example/",
    packages: entries.map((entry) => entry.packageName),
  };
  expect(marketSourceSchema.parse(source).packages).toEqual(source.packages);
  const plan = resolveInstallPlan(entries[0]!, entries, [], () => true);
  expect(plan).toHaveLength(entries.length);
  expect(plan.at(-1)?.manifest.id).toBe(entries[0]!.manifest.id);
});

it("inventories regular installation resources beyond the former per-file size cap", async () => {
  const root = await directory();
  const handle = await open(join(root, "model.bin"), "w");
  try {
    await handle.truncate(128 * 1024 * 1024 + 1);
  } finally {
    await handle.close();
  }
  expect(await scanInstallationLayout(root)).toEqual({
    files: ["model.bin"],
    links: [],
  });
});

it("reads every bundled package from a complete lock beyond the former count and byte caps", async () => {
  const root = await directory();
  const plugins = Array.from({ length: 1001 }, (_, index) => ({
    id: `example.plugin-${index}`,
    version: "1.0.0",
    directory: `plugin-${index}`,
    package: `plugin-${index}.yomni.tgz`,
    packageName: `@example/plugin-${index}`,
    sha256: "a".repeat(64),
    generation: "b".repeat(64),
    platform: process.platform,
    arch: process.arch,
    modules: process.versions.modules,
    source: {
      repository: "example/plugins",
      commit: "c".repeat(2500),
      dirty: false,
    },
  }));
  await writeFile(
    join(root, "lock.json"),
    JSON.stringify({ format: 2, plugins }),
  );
  expect((await readBundledPluginLock(root)).plugins).toHaveLength(
    plugins.length,
  );
});
