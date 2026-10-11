import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
export async function startPluginDev(plugin, host, options) {
  const bridge = await import(
    pathToFileURL(resolve(host, "tools/plugin-dev.mjs"))
  );
  return bridge.startPluginDev(plugin, host, options);
}
