import { pluginPath } from "../tools/workspace-paths.mjs";
import { join } from "node:path";
import type { PluginModule } from "@modera/contracts";
import type { PluginSource } from "@modera/plugin-host";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";
import { existsSync } from "node:fs";

export interface BuiltPlugin {
  source: PluginSource;
  module: PluginModule;
  resourcePath: string;
}
const built = new Map<string, Promise<BuiltPlugin>>();

/** Loads immutable bundled artifacts; explicit source fixtures may build first. */
export function builtPlugin(directory: string): Promise<BuiltPlugin> {
  const cached = built.get(directory);
  if (cached) return cached;
  const pending = (async () => {
    const target = pluginPath("", directory);
    if (existsSync(join(target, "src/index.ts"))) await buildPlugin(target);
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
