import { readdir, open, lstat } from "node:fs/promises";
import { join } from "node:path";
import type { PluginSource } from "@yomni/plugin-host";
import {
  localPluginSource,
  type LocalPluginSourceOptions,
} from "./local-plugin-source";
import type { ShippedPluginLocation } from "./product-plugin-root";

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
  {
    shipped,
    ...options
  }: Pick<LocalPluginSourceOptions, "discovery"> & {
    shipped?: ReadonlyMap<string, ShippedPluginLocation>;
  } = {},
): Promise<PluginDirectoryScan> {
  const sources: PluginSource[] = [];
  const errors: { id: string; message: string }[] = [];
  const seen = new Set<string>();
  const discover = async (
    directory: string,
    errorId: string,
    locked?: ShippedPluginLocation,
  ) => {
    try {
      const source = await localPluginSource(
        directory,
        {
          ...options,
          ...(locked?.archive ? { archive: true } : {}),
        },
        locked?.inspected,
      );
      if (
        locked &&
        (source.manifest.id !== errorId || source.resourcePath !== directory)
      )
        throw new Error("Bundled plugin no longer matches its locked source");
      if (seen.has(source.manifest.id))
        throw new Error("Duplicate plugin id: " + source.manifest.id);
      seen.add(source.manifest.id);
      sources.push(source);
    } catch (cause) {
      errors.push({ id: errorId, message: String(cause) });
    }
  };
  for (const [id, location] of shipped ?? [])
    await discover(location.directory, id, location);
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
      await discover(directory, entry.name);
    }
  }
  return { sources, errors };
}
