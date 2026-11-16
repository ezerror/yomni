import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import type { PluginModule } from "@yomni/contracts";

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
    const url = pathToFileURL(entry);
    url.searchParams.set("yomniActivation", randomUUID());
    loaded = await import(/* @vite-ignore */ url.href);
  }
  if (!loaded || typeof (loaded as PluginModule).activate !== "function")
    throw new Error("Plugin entry must export activate()");
  return loaded as PluginModule;
}
