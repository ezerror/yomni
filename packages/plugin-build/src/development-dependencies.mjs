import { mkdir, readdir, symlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

/** Mirror local and hoisted resolution without changing the installed dependency tree. */
export async function linkDevelopmentDependencies(
  source,
  workspace,
  target,
  overrides = {},
) {
  const inside = relative(workspace, source);
  const roots = [join(source, "node_modules")];
  if (!inside.startsWith("..") && !isAbsolute(inside))
    roots.push(join(workspace, "node_modules"));
  const packages = new Map(Object.entries(overrides));
  for (const root of roots) {
    const entries = await readdir(root).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      if (entry.startsWith(".")) continue;
      const names = entry.startsWith("@")
        ? (await readdir(join(root, entry))).map((name) => `${entry}/${name}`)
        : [entry];
      for (const name of names)
        if (!packages.has(name)) packages.set(name, join(root, name));
    }
  }
  await mkdir(target, { recursive: true });
  for (const [name, directory] of packages) {
    await mkdir(dirname(join(target, name)), { recursive: true });
    await symlink(
      directory,
      join(target, name),
      process.platform === "win32" ? "junction" : "dir",
    );
  }
}
