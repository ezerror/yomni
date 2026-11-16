import { inferComposerSourceMetadata } from "./composer-source-metadata.mjs";
import { readFile } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { createRequire } from "node:module";
import {
  inferToolProviderMetadata,
  hasToolProvider,
} from "./tool-provider-metadata.mjs";
import {
  hasAgentSupportProvider,
  inferAgentSupportMetadata,
} from "./agent-support-metadata.mjs";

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
  const declarationPath = resolve(root, pkg.yomni.manifest);
  const inside = relative(root, declarationPath);
  if (!inside || inside.startsWith("..") || isAbsolute(inside))
    throw new Error("Invalid declaration path");
  const originalDeclaration = await read(declarationPath);
  let rawDeclaration = hasToolProvider(originalDeclaration)
    ? inferToolProviderMetadata(pkg.yomni.id, originalDeclaration)
    : originalDeclaration;
  if (hasAgentSupportProvider(rawDeclaration))
    rawDeclaration = inferAgentSupportMetadata(pkg.yomni.id, rawDeclaration);
  rawDeclaration = inferComposerSourceMetadata(pkg.yomni.id, rawDeclaration);
  return {
    ...parsePluginPackage(rawPackage, rawDeclaration),
    rawPackage,
    rawDeclaration,
    declarationPath,
    metadataChanged:
      JSON.stringify(originalDeclaration) !== JSON.stringify(rawDeclaration),
  };
}
