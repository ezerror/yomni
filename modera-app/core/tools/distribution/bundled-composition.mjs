import { currentPluginId } from "../../packages/contracts/dist/index.js";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse, stringify } from "yaml";

/** The pinned release may predate a rename. Adapt only the generated shipped layer, never package bytes. */
export async function writeBundledComposition(
  source,
  pluginsRoot,
  destination,
) {
  const document = parse(await readFile(source, "utf8"));
  const ids = new Set();
  for (const entry of await readdir(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      ids.add(
        JSON.parse(
          await readFile(join(pluginsRoot, entry.name, "plugin.json"), "utf8"),
        ).id,
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  for (const profile of Object.values(document.profiles ?? {})) {
    for (const [configured, value] of Object.entries(profile.plugins ?? {})) {
      if (ids.has(configured)) continue;
      const actual = [...ids].find(
        (id) => currentPluginId(id) === currentPluginId(configured),
      );
      if (actual) {
        profile.plugins[actual] ??= value;
        delete profile.plugins[configured];
      }
    }
  }
  await writeFile(destination, stringify(document));
  return destination;
}
