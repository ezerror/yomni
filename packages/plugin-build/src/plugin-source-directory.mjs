import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
/** Finds actual package declarations; directory spelling never supplies identity. */
export function pluginSourceDirectory(root, name) {
  const matches = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const directory = join(root, entry.name),
      file = join(directory, "package.json");
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    if (!pkg.yomni?.id) continue;
    if (
      pkg.yomni.id === name ||
      pkg.name === name ||
      entry.name === name ||
      pkg.yomni.id === `yomni.${name}`
    )
      matches.push(directory);
  }
  if (matches.length !== 1)
    throw new Error(
      matches.length
        ? `Ambiguous plugin source: ${name}`
        : `Plugin source not found: ${name}`,
    );
  return matches[0];
}
