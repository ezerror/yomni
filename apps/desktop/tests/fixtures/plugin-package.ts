import { readFileSync } from "node:fs";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePluginPackage } from "@yomni/plugin-host";

/** Test data builder; writes only the formal npm protocol, never an old manifest. */
export function pluginPackageFiles(
  model: Record<string, any>,
): Record<string, string> {
  const {
    id,
    apiVersion = 1,
    name,
    version,
    main,
    description,
    lightweight,
    kind: _kind,
    ...declaration
  } = model;
  const pkg = {
    name: `fixture-${String(id).replace(/[^a-z0-9-]/g, "-")}`,
    version,
    type: "commonjs",
    description,
    ...(main ? { exports: main.startsWith("./") ? main : `./${main}` } : {}),
    yomni: {
      id,
      apiVersion,
      runtime: model.bundle ? "bundle" : lightweight ? "frontend" : "node",
      manifest: "./yomni-manifest.json",
    },
  };
  return {
    "package.json": JSON.stringify(pkg),
    "yomni-manifest.json": JSON.stringify({
      title: name,
      ...declaration,
      ...(lightweight ? { frontend: lightweight.frontend } : {}),
    }),
  };
}

export async function writePluginPackage(
  directory: string,
  model: Record<string, any>,
) {
  await mkdir(directory, { recursive: true });
  const files = pluginPackageFiles(model);
  const existing = await readFile(join(directory, "package.json"), "utf8")
    .then(JSON.parse)
    .catch((error) => {
      if (error.code === "ENOENT") return {};
      throw error;
    });
  files["package.json"] = JSON.stringify({
    ...existing,
    ...JSON.parse(files["package.json"]!),
  });
  for (const [path, text] of Object.entries(files))
    await writeFile(join(directory, path), text);
}

export function readPluginManifest(directory: string) {
  const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  return parsePluginPackage(
    pkg,
    JSON.parse(readFileSync(join(directory, pkg.yomni.manifest), "utf8")),
  ).manifest;
}
export async function writePluginMetadata(
  directory: string,
  changes: Record<string, unknown>,
) {
  const file = join(directory, "package.json");
  const existing = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...existing, ...changes }));
}
