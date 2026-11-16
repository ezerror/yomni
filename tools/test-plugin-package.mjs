import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";

/** Formal package data for development-tool tests, not a runtime import adapter. */
export async function writePluginPackage(directory, model) {
  const {
    id,
    apiVersion = 1,
    name = id,
    version = "1.0.0",
    main = "dist/index.cjs",
    description,
    lightweight,
    ...declaration
  } = model;
  await mkdir(directory, { recursive: true });
  const existing = await readFile(join(directory, "package.json"), "utf8")
    .then(JSON.parse)
    .catch((error) => {
      if (error.code === "ENOENT") return {};
      throw error;
    });
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      ...existing,
      name: `test-${id.replaceAll(".", "-")}`,
      version,
      description,
      type: "commonjs",
      ...(lightweight ? {} : { exports: `./${main.replace(/^\.\//, "")}` }),
      yomni: {
        id,
        apiVersion,
        runtime: lightweight ? "frontend" : "node",
        manifest: "./yomni-manifest.json",
      },
    }),
  );
  await writeFile(
    join(directory, "yomni-manifest.json"),
    JSON.stringify({
      title: name,
      permissions: [],
      declarations: {},
      ...declaration,
      ...(lightweight ? { frontend: lightweight.frontend } : {}),
    }),
  );
}
