import { existsSync } from "node:fs";
import { join } from "node:path";

// Optional examples may be absent from the locked bundled inventory.
const developmentPlugins = ["starlight-theme", "genshin-theme", "glass-theme"];

export function developmentPluginDirectories(core, pluginDir) {
  return [
    ...new Set([
      ...core,
      ...developmentPlugins.filter((name) => existsSync(join(pluginDir, name))),
    ]),
  ];
}
