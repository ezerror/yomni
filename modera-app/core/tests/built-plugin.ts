import { activateCommandPlugin } from "./command-plugin-fixture";
import { pluginPath } from "../tools/workspace-paths.mjs";
import { join } from "node:path";
import type { PluginModule } from "@modera/contracts";
import type { PluginSource } from "@modera/plugin-host";
import { buildSourcePlugin } from "../tools/plugin-build/source-build.mjs";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";
import { existsSync } from "node:fs";

export interface BuiltPlugin {
  source: PluginSource;
  module: PluginModule;
  resourcePath: string;
}
const built = new Map<string, Promise<PluginSource>>();

/** Loads immutable bundled artifacts; explicit source fixtures may build first. */
export async function builtPlugin(directory: string): Promise<BuiltPlugin> {
  let pending = built.get(directory);
  if (!pending) {
    pending = (async () => {
      const target = pluginPath("", directory);
      if (existsSync(join(target, "src/index.ts")))
        await buildSourcePlugin(target);
      return localPluginSource(target);
    })();
    built.set(directory, pending);
  }
  const source = await pending;
  // Reuse compilation/inspection, never a previously activated SDK instance.
  const module = await source.load();
  return {
    source,
    module: {
      ...module,
      activate: (context: Parameters<PluginModule["activate"]>[0]) =>
        activateCommandPlugin(module, context),
    },
    resourcePath: source.resourcePath!,
  };
}
