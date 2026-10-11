#!/usr/bin/env node
// Repository orchestration only. The distributable compiler lives in plugin-build.
import { resolve, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { spawnSync } from "node:child_process";
import {
  buildPlugin,
  discoverPlugins as discover,
  hostProvided,
  optionalProvided,
} from "../../packages/plugin-build/dist/build.mjs";
import { pluginsRoot } from "../workspace-paths.mjs";
import { createRequire } from "node:module";
const { parsePluginManifest } = createRequire(import.meta.url)(
  "../../packages/plugin-build/dist/manifest.cjs",
);
import { access, readFile } from "node:fs/promises";
export { buildPlugin, hostProvided, optionalProvided };
export const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
export const discoverPlugins = (root = pluginsRoot) =>
  root ? discover(root) : Promise.resolve([]);
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const targets =
    process.argv.length > 2
      ? process.argv.slice(2).map((p) => resolve(p))
      : await discoverPlugins();
  for (const directory of targets) {
    try {
      const hasSource = await access(join(directory, "src/index.ts")).then(
        () => true,
        () => false,
      );
      if (!hasSource) {
        const manifest = parsePluginManifest(
          JSON.parse(await readFile(join(directory, "plugin.json"), "utf8")),
        );
        await access(resolve(directory, manifest.main));
        process.stdout.write("using prebuilt " + manifest.id + "\n");
        continue;
      }
      const customBuild = join(directory, "tools/build.mjs");
      if (
        await access(customBuild).then(
          () => true,
          () => false,
        )
      ) {
        const result = spawnSync(process.execPath, [customBuild], {
          cwd: directory,
          stdio: "inherit",
          windowsHide: true,
        });
        if (result.error) throw result.error;
        if (result.status !== 0)
          throw new Error(`Plugin build failed: ${directory}`);
        continue;
      }
      const result = await buildPlugin(directory);
      process.stdout.write(
        "built " +
          result.manifest.id +
          " -> " +
          relative(repoRoot, result.output) +
          "\n",
      );
    } catch (error) {
      process.stderr.write(String(error.message ?? error) + "\n");
      process.exitCode = 1;
    }
  }
}
