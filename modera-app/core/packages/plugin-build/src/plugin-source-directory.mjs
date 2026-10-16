import { existsSync } from "node:fs";
import { join } from "node:path";

/** Resolve mixed migrated/legacy source repositories without plugin-specific maps. */
export function pluginSourceDirectory(root, name) {
  const shortName = name
    .replace(/^(?:modera|pal)\./, "")
    .replace(/^(?:plugin|pal)-/, "");
  const candidates = [
    join(root, `pal-${shortName}`),
    join(root, `plugin-${shortName}`),
  ];
  const found = candidates.filter((directory) =>
    existsSync(join(directory, "plugin.json")),
  );
  if (found.length > 1)
    throw new Error(`Ambiguous plugin source: ${found.join(", ")}`);
  return (
    found[0] ??
    join(
      root,
      `${name.startsWith("pal.") || name.startsWith("pal-") ? "pal" : "plugin"}-${shortName}`,
    )
  );
}
