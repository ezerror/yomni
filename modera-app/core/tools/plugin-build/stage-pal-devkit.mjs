import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";

/** Publish the same implementation under the new scope; do not fork SDK sources. */
export async function stagePalDevkit(packages, outputRoot) {
  await mkdir(outputRoot, { recursive: true });
  const root = await mkdtemp(join(resolve(outputRoot), "pal-"));
  const staged = [];
  for (const directory of packages) {
    const manifest = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    );
    const name = manifest.name.replace(/^@modera\//, "");
    if (name === manifest.name || !/^[a-z-]+$/.test(name))
      throw new Error("Expected a scoped host package");
    const target = join(root, name);
    await mkdir(target);
    for (const entry of manifest.files)
      await cp(join(directory, entry), join(target, entry), {
        recursive: true,
      });
    const replace = (text) =>
      text
        .replaceAll("@modera/", "@pal/")
        .replaceAll("@modera\\/", "@pal\\/")
        .replaceAll("__moderaTrustedRenderer", "__palTrustedRenderer")
        .replaceAll("moderaPlugin", "palPlugin")
        .replaceAll("modera-plugin pack", "pal-plugin pack")
        .replaceAll("modera-plugin release", "pal-plugin release");
    const update = async (directory) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await update(path);
        else if (/\.(?:[cm]?js|[cm]?ts|json)$/.test(entry.name))
          await writeFile(path, replace(await readFile(path, "utf8")));
      }
    };
    await update(target);
    manifest.name = `@pal/${name}`;
    // This is a distribution snapshot: source build hooks must not run here.
    delete manifest.scripts;
    delete manifest.devDependencies;
    if (manifest.bin)
      manifest.bin = Object.fromEntries(
        Object.entries(manifest.bin).map(([key, value]) => [
          key.replace(/^modera-/, "pal-"),
          value,
        ]),
      );
    await writeFile(
      join(target, "package.json"),
      replace(JSON.stringify(manifest, null, 2)) + "\n",
    );
    staged.push(target);
  }
  return staged;
}
