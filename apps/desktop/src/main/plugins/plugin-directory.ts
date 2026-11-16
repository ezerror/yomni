import { readdir, open, lstat } from "node:fs/promises";
import { join } from "node:path";
import type { PluginSource } from "@yomni/plugin-host";
import {
  localPluginSource,
  type LocalPluginSourceOptions,
} from "./local-plugin-source";

export interface PluginDirectoryScan {
  sources: PluginSource[];
  errors: { id: string; message: string }[];
}

/**
 * Discovers plugins by scanning each root for immediate subdirectories that
 * carry package.json with an explicit Yomni entry. Discovery never evaluates
 * plugin code, so a broken plugin degrades to one error entry instead of
 * taking the scan down.
 */
export async function scanPluginDirectories(
  roots: readonly string[],
  options: Pick<LocalPluginSourceOptions, "discovery"> = {},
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
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const directory = join(root, entry.name);
      try {
        // A plugins root also holds docs, node_modules and caches. Only a
        // directory that claims to be a plugin can fail as one.
        const file = join(directory, "package.json");
        const info = await lstat(file);
        if (!info.isFile() || info.isSymbolicLink())
          throw new Error("Invalid plugin package metadata");
        const handle = await open(file, "r");
        let metadata: { yomni?: unknown };
        try {
          // Formal package/declaration parsing remains in inspectPluginPackage.
          metadata = JSON.parse(await handle.readFile("utf8"));
        } finally {
          await handle.close();
        }
        if (!metadata.yomni) continue;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "ENOENT")
          errors.push({ id: entry.name, message: String(cause) });
        continue;
      }
      try {
        const source = await localPluginSource(directory, options);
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
