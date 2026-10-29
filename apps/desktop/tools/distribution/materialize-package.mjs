import { cp, mkdir, readFile, realpath } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { isAbsolute, join, relative, resolve } from "node:path";

/** Turn a prepared pnpm package into an ordinary, relocatable Node package.
 * Resolution uses its own installation only; no host dependencies or live links.
 * Ancestor reuse preserves cycles and differing dependency versions like Node does.
 */
export async function materializePackage(source, destination, installation) {
  const boundary = await realpath(installation);
  const copies = new Map();
  const inside = (path) => {
    const part = relative(boundary, path);
    if (part.startsWith("..") || isAbsolute(part))
      throw new Error("Plugin dependency escapes its prepared installation");
  };
  const visit = async (input, output) => {
    const directory = await realpath(input);
    inside(directory);
    copies.set(resolve(output), directory);
    await cp(directory, output, {
      recursive: true,
      dereference: true,
      filter: (path) => path !== join(directory, "node_modules"),
    });
    const pkg = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    );
    const names = new Set(
      Object.keys({
        ...pkg.dependencies,
        ...pkg.optionalDependencies,
        ...pkg.peerDependencies,
      }),
    );
    const sourceRequire = createRequire(join(directory, "package.json"));
    const targetRequire = createRequire(join(output, "package.json"));
    for (const name of names) {
      if (isBuiltin(name)) continue;
      if (
        !/^(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+$/.test(name) ||
        name.split("/").some((part) => part === "." || part === "..")
      )
        throw new Error("Invalid plugin dependency name");
      let dependency;
      for (const parent of sourceRequire.resolve.paths(name) ?? []) {
        // A missing optional peer may exist in the development host. It is not
        // part of this sealed installation and must not enter product assembly.
        const candidate = join(parent, name);
        const local = relative(boundary, candidate);
        if (local.startsWith("..") || isAbsolute(local)) continue;
        try {
          await readFile(join(candidate, "package.json"));
          dependency = await realpath(candidate);
          break;
        } catch (error) {
          if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
        }
      }
      if (!dependency) {
        if (
          pkg.optionalDependencies?.[name] ||
          pkg.peerDependenciesMeta?.[name]?.optional
        )
          continue;
        throw new Error(`Prepared plugin dependency missing: ${name}`);
      }
      inside(dependency);
      const existing = (targetRequire.resolve.paths(name) ?? [])
        .map((parent) => copies.get(resolve(parent, name)))
        .find(Boolean);
      if (existing === dependency) continue;
      const target = join(output, "node_modules", name);
      await mkdir(join(target, ".."), { recursive: true });
      await visit(dependency, target);
    }
  };
  await visit(source, destination);
}
