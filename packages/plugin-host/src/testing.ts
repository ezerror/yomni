import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginManifest } from "@yomni/contracts";
import { parsePluginPackage, parsePluginNpmPackage } from "./plugin-package";

/**
 * Reads package.json and its Yomni declaration with the host's own parser,
 * so a test sees exactly what the application loads at startup — including a
 * failure when package identity and declarations disagree.
 *
 * This is deliberately the *only* way a test should reach a plugin it does not
 * own: a plugin's internals are not part of any contract, and a plugin
 * installed from a package ships `dist` without `src`. A plugin's own test
 * suite may import its own `src` directly, exactly like any other package.
 */
export function readPluginManifest(directory: string | URL): PluginManifest {
  const root =
    typeof directory === "string" ? directory : fileURLToPath(directory);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  // Parse metadata before following the explicit declaration path.
  const metadata = parsePluginNpmPackage(pkg);
  return parsePluginPackage(
    pkg,
    JSON.parse(readFileSync(join(root, metadata.yomni.manifest), "utf8")),
  ).manifest;
}
