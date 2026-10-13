import { readdir, rm } from "node:fs/promises";
import { join, resolve, relative, isAbsolute, sep } from "node:path";

/** Only staging runtime files are removed; native binaries and licenses remain. */
export async function pruneRuntime(root) {
  root = resolve(root);
  if (!root.split(sep).includes("staging"))
    throw new Error("Runtime pruning requires a staging directory");
  async function remove(path) {
    const inside = relative(root, resolve(path));
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unsafe runtime prune");
    await rm(path, { recursive: true, force: true });
  }
  async function walk(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const target = join(path, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (
          ["test", "tests", "__tests__", "typings", ".github"].includes(
            entry.name,
          )
        )
          await remove(target);
        else await walk(target);
      } else if (/\.map$|\.d\.(ts|mts|cts)$/.test(entry.name))
        await remove(target);
    }
  }
  await walk(root);
  // Electron is supplied by the packaged executable, including its built-in API.
  // Offline staging may copy the development package's second runtime binary.
  await remove(join(root, "electron"));
  for (const name of ["node-pty", "better-sqlite3"])
    for (const directory of ["deps", "src", "third_party", "scripts"])
      await remove(join(root, name, directory));
  for (const name of ["node-pty", "better-sqlite3"]) {
    const prebuilds = join(root, name, "prebuilds");
    for (const directory of await readdir(prebuilds).catch(() => []))
      if (
        ![
          `${process.platform}-${process.arch}`,
          `${process.platform}-${process.arch}.node`,
        ].includes(directory)
      )
        await remove(join(prebuilds, directory));
  }
}
