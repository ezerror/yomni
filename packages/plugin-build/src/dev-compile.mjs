import { readPluginDescription } from "./package-description.mjs";
import { buildPlugin } from "./build.mjs";
import { inferHostRequirements } from "./requirements.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
const root = process.argv[2];
const { manifest } = await buildPlugin(root);
const { package: pkg, rawDeclaration } = await readPluginDescription(root);
const requiresHost = inferHostRequirements(root, manifest);
await writeFile(
  join(root, pkg.yomni.manifest),
  JSON.stringify({ ...rawDeclaration, requiresHost }, null, 2),
);
