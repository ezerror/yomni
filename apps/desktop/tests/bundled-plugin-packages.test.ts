import { it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { offlineFixture } from "./fixtures/offline-package.mjs";
import { readPluginManifest } from "./fixtures/plugin-package";
import { inventoryRuntime } from "../../../tools/bundled-plugins.mjs";
import { fileURLToPath } from "node:url";
import { unpackBundledPlugins } from "../src/main/plugins/bundled-plugin-packages";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";

it("ships the browser package and enables it in the default profile", async () => {
  const packages = fileURLToPath(
    new URL("../plugin-packages", import.meta.url),
  );
  const lock = JSON.parse(await readFile(join(packages, "lock.json"), "utf8"));
  expect(
    lock.plugins.find((item: { id: string }) => item.id === "yomni.browser"),
  ).toMatchObject({ directory: "browser", version: "0.1.2" });
  const defaults = await readFile(
    new URL("../config/default.yml", import.meta.url),
    "utf8",
  );
  expect(defaults).toContain("yomni.browser: { enabled: true }");
  const root = await unpackBundledPlugins(
    packages,
    join(packages, "../artifacts/bundled-plugins"),
    "0.1.0",
    ["yomni.browser"],
    inventoryRuntime(lock),
  );
  const manifest = readPluginManifest(join(root, "browser"));
  expect(manifest.id).toBe("yomni.browser");
  expect(manifest.version).toBe("0.1.2");
  expect(
    manifest.tools?.some(
      (tool: { id: string }) => tool.id === "browser_navigate",
    ),
  ).toBe(true);
  expect(await readFile(join(root, "browser", manifest.main))).not.toHaveLength(
    0,
  );
});

it("ships knowledge as a default-enabled host renderer with its PDF worker", async () => {
  const packages = fileURLToPath(
    new URL("../plugin-packages", import.meta.url),
  );
  const lock = JSON.parse(await readFile(join(packages, "lock.json"), "utf8"));
  expect(
    lock.plugins.find((item: { id: string }) => item.id === "yomni.knowledge"),
  ).toMatchObject({
    directory: "knowledge",
    packageName: "@yomni/plugin-knowledge",
    version: "0.14.0",
  });
  const defaults = await readFile(
    new URL("../config/default.yml", import.meta.url),
    "utf8",
  );
  expect(defaults).toContain("yomni.knowledge: { enabled: true }");
  const official = JSON.parse(
    await readFile(
      new URL("../config/official-plugins.json", import.meta.url),
      "utf8",
    ),
  );
  expect(
    official.plugins.find(
      (item: { id: string }) => item.id === "yomni.knowledge",
    ),
  ).toMatchObject({
    directory: "knowledge",
    sourceDirectory: "plugins/knowledge",
  });
  const root = await unpackBundledPlugins(
    packages,
    join(packages, "../artifacts/bundled-plugins"),
    "0.1.0",
    ["yomni.knowledge"],
    inventoryRuntime(lock),
  );
  const manifest = readPluginManifest(join(root, "knowledge"));
  expect(manifest.frontends).toBeUndefined();
  expect(manifest.hostRenderers?.["knowledge-workbench"]).toEqual({
    root: "dist/ui",
    entry: "index.js",
  });
  expect(
    manifest.tools?.some(
      (tool: { id: string }) => tool.id === "knowledge_search",
    ),
  ).toBe(true);
  for (const file of [
    manifest.main,
    "dist/ui/index.js",
    "dist/ui/pdf.worker.js",
  ])
    expect(await readFile(join(root, "knowledge", file))).not.toHaveLength(0);
});

async function fixture(
  run: (root: string, packages: string, cache: string) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "yomni-bundled-test-"));
  const packages = join(root, "packages"),
    cache = join(root, "cache");
  await mkdir(packages);
  const { bytes, entry } = await offlineFixture(
    {
      id: "example.test",
      version: "1.0.0",
      frontends: { panel: { root: "dist/ui", entry: "index.html" } },
    },
    {
      "dist/ui/index.html": "<main>test</main>",
      "dist/binary.wasm": Buffer.from([0, 255, 128, 1]),
    },
  );
  entry.directory = "test";
  entry.package = "test.yomni.tgz";
  await writeFile(join(packages, entry.package), bytes);
  await writeFile(
    join(packages, "lock.json"),
    JSON.stringify({ format: 2, plugins: [entry] }),
  );
  try {
    await run(root, packages, cache);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("extracts binary assets without evaluating code and safely reuses the immutable cache", () =>
  fixture(async (_root, packages, cache) => {
    const root = await unpackBundledPlugins(packages, cache, "0.1.0");
    expect(await readFile(join(root, "test/dist/binary.wasm"))).toEqual(
      Buffer.from([0, 255, 128, 1]),
    );
    expect(await unpackBundledPlugins(packages, cache, "0.1.0")).toBe(root);
  }));

it("rejects modified package bytes before extraction", () =>
  fixture(async (_root, packages, cache) => {
    await writeFile(join(packages, "test.yomni.tgz"), "tampered");
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow("digest mismatch");
  }));

it("does not hash code or frontend dependencies while retaining declaration checks", () =>
  fixture(async (_root, packages, cache) => {
    const root = await unpackBundledPlugins(packages, cache, "0.1.0");
    const source = await localPluginSource(join(root, "test"));
    await writeFile(
      join(root, "test", source.manifest.main),
      "throw new Error('must not execute');",
    );
    await unpackBundledPlugins(packages, cache, "0.1.0");
    await expect(source.load()).rejects.toThrow("must not execute");
    await expect(
      source.readFrontend!("panel", "index.html"),
    ).resolves.toMatchObject({ body: expect.any(Uint8Array) });
  }));

it("rechecks the package after concurrent frontend reads", () =>
  fixture(async (_root, packages, cache) => {
    const root = await unpackBundledPlugins(packages, cache, "0.1.0");
    const folder = join(root, "test");
    const source = await localPluginSource(folder);
    const read = () => source.readFrontend!("panel", "index.html");
    await Promise.all([read(), read()]);
    const file = join(folder, "yomni-manifest.json");
    const declaration = JSON.parse(await readFile(file, "utf8"));
    declaration.title = "Changed declaration";
    await writeFile(file, JSON.stringify(declaration));
    await expect(read()).rejects.toThrow(/declaration changed/i);
  }));

it("rejects changed declarations without inspecting dependency file contents", () =>
  fixture(async (_root, packages, cache) => {
    const root = await unpackBundledPlugins(packages, cache, "0.1.0");
    const file = join(root, "test", "yomni-manifest.json");
    const declaration = JSON.parse(await readFile(file, "utf8"));
    declaration.title = "Changed declaration";
    await writeFile(file, JSON.stringify(declaration));
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow("declaration changed");
    await expect(localPluginSource(join(root, "test"))).rejects.toThrow(
      "declaration changed",
    );
  }));

it("rejects unknown selections, mismatched identities and incompatible hosts", () =>
  fixture(async (_root, packages, cache) => {
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0", ["example.missing"]),
    ).rejects.toThrow("is missing");
    await expect(
      unpackBundledPlugins(packages, cache, "0.0.1"),
    ).rejects.toThrow("Incompatible");
    const lock = JSON.parse(
      await readFile(join(packages, "lock.json"), "utf8"),
    );
    lock.plugins[0].version = "2.0.0";
    await writeFile(join(packages, "lock.json"), JSON.stringify(lock));
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow("identity/preparation mismatch");
  }));

it("rejects unsafe inventory paths and duplicate plugin IDs", () =>
  fixture(async (_root, packages, cache) => {
    const lock = JSON.parse(
      await readFile(join(packages, "lock.json"), "utf8"),
    );
    lock.plugins[0].directory = "../escape";
    await writeFile(join(packages, "lock.json"), JSON.stringify(lock));
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow();
    lock.plugins[0].directory = "test";
    lock.plugins.push({
      ...lock.plugins[0],
      directory: "other",
      package: "other.yomni.tgz",
    });
    await writeFile(join(packages, "lock.json"), JSON.stringify(lock));
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow("Duplicate");
  }));

it("rejects cache tampering and injected plugin directories", () =>
  fixture(async (_root, packages, cache) => {
    const root = await unpackBundledPlugins(packages, cache, "0.1.0");
    await mkdir(join(root, "injected"));
    await expect(
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ).rejects.toThrow("Unexpected");
    await rm(join(root, "injected"), { recursive: true });
    await writeFile(join(root, "test/dist/binary.wasm"), "tampered");
    await expect(unpackBundledPlugins(packages, cache, "0.1.0")).resolves.toBe(
      root,
    );
  }));

it("supports concurrent extraction into the same content-addressed cache", () =>
  fixture(async (_root, packages, cache) => {
    const roots = await Promise.all([
      unpackBundledPlugins(packages, cache, "0.1.0"),
      unpackBundledPlugins(packages, cache, "0.1.0"),
    ]);
    expect(roots[0]).toBe(roots[1]);
  }));
