import { pluginPath } from "../tools/workspace-paths.mjs";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePluginManifest } from "@modera/plugin-host";
import type { PluginManifest } from "@modera/contracts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Reads a first-party plugin's manifest and validates it with the host's own
 * parser, so a test sees exactly what the application loads at startup —
 * including a failure when `plugin.json` and the plugin disagree.
 */
export function pluginManifest(id: string): PluginManifest {
  const file = pluginPath("", id, "plugin.json");
  return parsePluginManifest(JSON.parse(readFileSync(file, "utf8")));
}
