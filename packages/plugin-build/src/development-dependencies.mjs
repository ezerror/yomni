import { access, mkdir, readFile, symlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

/** Link declared dependencies without importing unrelated workspace directory trees. */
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
  const metadata = JSON.parse(
    await readFile(join(source, "package.json"), "utf8"),
  );
  const names = new Set([
    ...Object.keys(metadata.dependencies ?? {}),
    ...Object.keys(metadata.devDependencies ?? {}),
    ...Object.keys(metadata.peerDependencies ?? {}),
    ...Object.keys(metadata.optionalDependencies ?? {}),
  ]);
  for (const name of names) {
    if (packages.has(name)) continue;
    for (const root of roots) {
      const directory = join(root, name);
      try {
        await access(directory);
        packages.set(name, directory);
        break;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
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
