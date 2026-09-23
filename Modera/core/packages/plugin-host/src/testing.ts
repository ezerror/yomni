import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginManifest } from "@modera/contracts";
import { parsePluginManifest } from "./manifest";

/**
 * Reads `<directory>/plugin.json` and validates it with the host's own parser,
 * so a test sees exactly what the application loads at startup — including a
 * failure when `plugin.json` and the plugin disagree.
 *
 * This is deliberately the *only* way a test should reach a plugin it does not
 * own: a plugin's internals are not part of any contract, and a plugin
 * installed from a package ships `dist` without `src`. A plugin's own test
 * suite may import its own `src` directly, exactly like any other package.
 */
export function readPluginManifest(directory: string | URL): PluginManifest {
  const file =
    typeof directory === "string"
      ? join(directory, "plugin.json")
      : fileURLToPath(new URL("plugin.json", directory));
  return parsePluginManifest(JSON.parse(readFileSync(file, "utf8")));
}
