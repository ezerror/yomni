import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";

/** The default composition is the sole source of shipped plugin membership. */
export async function corePluginDirectories(
  configFile,
  pluginsRoot,
  builtinSkillIds = [],
) {
  const composition = parse(await readFile(configFile, "utf8"));
  const ids = Object.keys(composition?.profiles?.default?.plugins ?? {});
  if (!pluginsRoot) return [];
  const entries = await readdir(pluginsRoot, { withFileTypes: true });
  const byId = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    try {
      const metadata = JSON.parse(
        await readFile(join(pluginsRoot, entry.name, "package.json"), "utf8"),
      );
      if (!metadata.yomni) continue;
      const manifest = { id: metadata.yomni.id };
      if (byId.has(manifest.id))
        throw new Error(`Duplicate plugin id: ${manifest.id}`);
      byId.set(manifest.id, entry.name);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return ids
    .filter((id) => !builtinSkillIds.includes(id))
    .map((id) => {
      const directory = byId.get(id);
      if (!directory) throw new Error(`Default plugin is missing: ${id}`);
      return directory;
    });
}
