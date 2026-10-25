import { pluginPath } from "../tools/workspace-paths.mjs";
import { readPluginManifest } from "./fixtures/plugin-package";
import type { PluginManifest } from "@anypal/contracts";

/**
 * Reads a first-party plugin's manifest and validates it with the host's own
 * parser, so a test sees exactly what the application loads at startup —
 * using the same package/declaration contract as startup.
 */
export function pluginManifest(id: string): PluginManifest {
  return readPluginManifest(pluginPath("", id));
}
