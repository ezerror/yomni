import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { PluginModule } from "@modera/contracts";

/** Uses the plugin's ordinary Node dependency tree. No host path injection. */
export async function loadNodePlugin(
  entry: string,
  type: "module" | "commonjs",
): Promise<PluginModule> {
  let loaded: unknown;
  if (
    entry.endsWith(".cjs") ||
    (entry.endsWith(".js") && type === "commonjs")
  ) {
    const require = createRequire(entry);
    delete require.cache[entry];
    loaded = require(entry);
  } else {
    loaded = await import(/* @vite-ignore */ pathToFileURL(entry).href);
  }
  if (!loaded || typeof (loaded as PluginModule).activate !== "function")
    throw new Error("Plugin entry must export activate()");
  return loaded as PluginModule;
}
