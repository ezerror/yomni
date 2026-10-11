import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginSource } from "@modera/plugin-host";
import { localPluginSource } from "./local-plugin-source";

export interface PluginDirectoryScan {
  sources: PluginSource[];
  errors: { id: string; message: string }[];
}

/**
 * Discovers plugins by scanning each root for immediate subdirectories that
 * carry a plugin.json. Discovery reads manifests only and never evaluates
 * plugin code, so a broken plugin degrades to one error entry instead of
 * taking the scan down.
 */
export async function scanPluginDirectories(
  roots: readonly string[],
): Promise<PluginDirectoryScan> {
  const sources: PluginSource[] = [];
  const errors: { id: string; message: string }[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      // A missing plugins root is normal: nothing is installed there yet.
      continue;
    }
    for (const entry of [...entries].sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (!entry.isDirectory()) continue;
      const directory = join(root, entry.name);
      try {
        // A plugins root also holds docs, node_modules and caches. Only a
        // directory that claims to be a plugin can fail as one.
        await readFile(join(directory, "plugin.json"), "utf8");
      } catch {
        continue;
      }
      try {
        const source = await localPluginSource(directory);
        if (seen.has(source.manifest.id))
          throw new Error("Duplicate plugin id: " + source.manifest.id);
        seen.add(source.manifest.id);
        sources.push(source);
      } catch (cause) {
        errors.push({ id: entry.name, message: String(cause) });
      }
    }
  }
  return { sources, errors };
}
