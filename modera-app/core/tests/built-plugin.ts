import { pluginPath } from "../tools/workspace-paths.mjs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginModule } from "@modera/contracts";
import type { PluginSource } from "@modera/plugin-host";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export interface BuiltPlugin {
  source: PluginSource;
  module: PluginModule;
  /** Always set: the built copy the plugin resolves its own files from. */
  resourcePath: string;
}

const built = new Map<string, Promise<BuiltPlugin>>();

/**
 * Loads a first-party plugin the way the application loads an installed one:
 * bundled by the plugin build tool, then resolved and required through the
 * host's own local-plugin path, reading `plugin.json` and `dist/index.cjs` and
 * never the source tree.
 *
 * Core tests must not import `plugins/<id>/src`. A plugin published to npm
 * ships `plugin.json` + `dist/` and no source tree at all, so a
 * test reaching into `src` exercises something no real plugin could do. Going
 * through this fixture instead means the same assertions would hold against a
 * plugin installed from anywhere else — which is the property the split exists
 * to guarantee.
 *
 * The build happens in place rather than in a temporary copy. A plugin resolves
 * its dependencies by walking up to the repository's `node_modules` (workspace's
 * `iconv-lite` is one), so a copy anywhere else cannot be built at all, and
 * building here produces exactly the artifact the application loads. `dist/` is
 * ignored by git, and because nothing is copied there is nothing to clean up.
 *
 * The build is cached per directory, so a file that needs the same plugin in
 * several tests bundles it once.
 */
export function builtPlugin(directory: string): Promise<BuiltPlugin> {
  const cached = built.get(directory);
  if (cached) return cached;
  const pending = (async () => {
    const target = pluginPath("", directory);
    await buildPlugin(target);
    const source = await localPluginSource(target);
    return {
      source,
      module: await source.load(),
      resourcePath: source.resourcePath ?? target,
    };
  })();
  built.set(directory, pending);
  return pending;
}
