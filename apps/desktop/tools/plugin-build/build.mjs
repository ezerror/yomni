#!/usr/bin/env node
// Repository orchestration only. The distributable compiler lives in plugin-build.
import { resolve, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { buildSourcePlugin } from "./source-build.mjs";
import {
  buildPlugin,
  discoverPlugins as discover,
} from "../../../../packages/plugin-build/dist/build.mjs";
import { pluginSourcesRoot } from "../workspace-roots.mjs";
import { createRequire } from "node:module";
import { readPluginDescription } from "../../../../packages/plugin-build/dist/package-description.mjs";
import { access, readFile } from "node:fs/promises";
export { buildPlugin };
export const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
export const discoverPlugins = (root = pluginSourcesRoot) =>
  root ? discover(root) : Promise.resolve([]);
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const targets =
    process.argv.length > 2
      ? process.argv.slice(2).map((p) => resolve(p))
      : await discoverPlugins(
          process.env.YOMNI_PLUGINS_DIR ??
            process.env.YOMNI_PLUGINS_DIR ??
            pluginSourcesRoot,
        );
  for (const directory of targets) {
    try {
      const hasSource = await access(join(directory, "src/index.ts")).then(
        () => true,
        () => false,
      );
      if (!hasSource) {
        const { manifest } = await readPluginDescription(directory);
        if (manifest.main) {
          await access(resolve(directory, manifest.main));
          process.stdout.write("using prebuilt " + manifest.id + "\n");
          continue;
        }
      }
      await buildSourcePlugin(directory);
      process.stdout.write("built " + relative(repoRoot, directory) + "\n");
    } catch (error) {
      process.stderr.write(String(error.message ?? error) + "\n");
      process.exitCode = 1;
    }
  }
}
