import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Configure a detached plugin checkout using already-built distribution tarballs. */
export async function prepareIndependentPlugin(directory, devkit) {
  const pkg = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  );
  const vendor = join(directory, "vendor");
  await mkdir(vendor, { recursive: true });
  for (const [name, filename] of Object.entries(devkit)) {
    await cp(filename, join(vendor, filename.split(/[\\/]/).at(-1)));
    const spec = `file:vendor/${filename.split(/[\\/]/).at(-1)}`;
    if (
      name === "@modera/ui" &&
      !pkg.dependencies?.[name] &&
      !pkg.devDependencies?.[name]
    )
      continue;
    const section = pkg.dependencies?.[name]
      ? "dependencies"
      : "devDependencies";
    pkg[section] ??= {};
    pkg[section][name] = spec;
  }
  for (const section of ["dependencies", "devDependencies"]) {
    delete pkg[section]?.["modera-workspace"];
    for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
      if (spec.startsWith("file:") && !spec.startsWith("file:vendor/")) {
        throw new Error(`Unresolved local dependency: ${name}: ${spec}`);
      }
    }
  }
  pkg.scripts ??= {};
  pkg.scripts.build ??= "modera-plugin-build .";
  pkg.scripts.pack = "modera-plugin pack .";
  pkg.scripts.release = "modera-plugin release . --publish";
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify(pkg, null, 2) + "\n",
  );
  let ignore = "";
  try {
    ignore = await readFile(join(directory, ".gitignore"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  for (const pattern of [
    "/node_modules/",
    "/dist/",
    "/release/",
    ".env",
    ".env.*",
  ]) {
    if (!ignore.split(/\r?\n/).includes(pattern)) ignore += `\n${pattern}\n`;
  }
  await writeFile(join(directory, ".gitignore"), ignore);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [, , directory, mapping] = process.argv;
  if (!directory || !mapping)
    throw new Error(
      "Usage: prepare-independent-plugin <checkout> <devkit-map.json>",
    );
  const map = JSON.parse(await readFile(mapping, "utf8"));
  await prepareIndependentPlugin(
    resolve(directory),
    Object.fromEntries(
      Object.entries(map).map(([name, path]) => [
        name,
        resolve(dirname(resolve(mapping)), path),
      ]),
    ),
  );
}
