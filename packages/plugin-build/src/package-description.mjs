import { readFile } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { createRequire } from "node:module";

const { parsePluginNpmPackage, parsePluginPackage } = createRequire(
  import.meta.url,
)("./package-parser.cjs");

/** Static package inspection shared by build, pack and development tooling. */
export async function readPluginDescription(directory) {
  const root = resolve(directory);
  const read = async (path) => {
    const text = await readFile(path, "utf8");
    if (Buffer.byteLength(text) > 256_000)
      throw new Error("Plugin metadata too large");
    return JSON.parse(text);
  };
  const rawPackage = await read(join(root, "package.json"));
  const pkg = parsePluginNpmPackage(rawPackage);
  const declarationPath = resolve(root, pkg.pal.manifest);
  const inside = relative(root, declarationPath);
  if (!inside || inside.startsWith("..") || isAbsolute(inside))
    throw new Error("Invalid declaration path");
  const rawDeclaration = await read(declarationPath);
  return {
    ...parsePluginPackage(rawPackage, rawDeclaration),
    rawPackage,
    rawDeclaration,
  };
}
