import { writePluginPackage } from "./test-plugin-package.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cachedPluginBuild,
  pluginBuildFingerprint,
  pluginBuildOutputs,
  readPluginBuildCache,
  writePluginBuildCache,
} from "./plugin-build-cache.mjs";

test("plugin cache follows source changes and missing build outputs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-plugin-cache-"));
  try {
    execFileSync("git", ["init", "-q", directory]);
    await writeFile(join(directory, ".gitignore"), "dist/\n");
    await writePluginPackage(directory, {
      id: "yomni.fixture",
      main: "dist/index.cjs",
      frontends: { panel: { root: "dist/ui", entry: "index.html" } },
    });
    await mkdir(join(directory, "src"));
    await writeFile(
      join(directory, "src/index.ts"),
      "export const value = 1;\n",
    );
    await mkdir(join(directory, "dist/ui"), { recursive: true });
    await writeFile(join(directory, "dist/index.cjs"), "exports.value = 1;\n");
    await writeFile(join(directory, "dist/ui/index.html"), "<main></main>\n");
    const fingerprint = await pluginBuildFingerprint(directory);
    const outputs = await pluginBuildOutputs(directory);
    const cachePath = join(directory, "artifacts/build-cache.json");
    const cache = {
      format: 1,
      plugins: { [directory]: { fingerprint, outputs } },
    };
    await writePluginBuildCache(cachePath, cache);
    const restored = await readPluginBuildCache(cachePath);
    assert.equal(
      cachedPluginBuild(directory, fingerprint, outputs, restored),
      true,
    );
    await writeFile(join(directory, "dist/index.cjs"), "exports.value = 2;\n");
    assert.equal(await pluginBuildFingerprint(directory), fingerprint);
    await writeFile(
      join(directory, "src/index.ts"),
      "export const value = 2;\n",
    );
    assert.notEqual(await pluginBuildFingerprint(directory), fingerprint);
    await mkdir(join(directory, "vendor"));
    await writeFile(join(directory, "vendor/sdk.tgz"), "new sdk");
    assert.notEqual(await pluginBuildFingerprint(directory), fingerprint);
    await rm(join(directory, "dist/ui/index.html"));
    assert.equal(await pluginBuildOutputs(directory), null);
    assert.equal(
      cachedPluginBuild(directory, fingerprint, null, restored),
      false,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("shared SDK or workspace dependency changes invalidate plugin outputs", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-build-shared-"));
  try {
    const plugin = join(root, "plugin");
    await mkdir(plugin);
    await writeFile(join(plugin, "source.ts"), "export const value = 1;");
    const stamp = join(root, "sdk.json");
    await writeFile(stamp, "first");
    const before = await pluginBuildFingerprint(plugin, [stamp]);
    await writeFile(stamp, "second");
    assert.notEqual(await pluginBuildFingerprint(plugin, [stamp]), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
