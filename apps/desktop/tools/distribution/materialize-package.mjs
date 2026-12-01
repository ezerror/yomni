import { cp, readFile, realpath } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

async function preparedPackages(root, boundary) {
  const packages = new Map();
  const shared = new Map();
  const pending = new Set([root]);
  const isInside = (path) => {
    const part = relative(boundary, path);
    return part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
  };
  const assertInside = (path) => {
    if (!isInside(path))
      throw new Error("Plugin dependency escapes its prepared installation");
  };

  assertInside(root);
  for (const directory of pending) {
    const manifestFile = join(directory, "package.json");
    const pkg = JSON.parse(await readFile(manifestFile, "utf8"));
    const names = new Set(
      Object.keys({
        ...pkg.dependencies,
        ...pkg.optionalDependencies,
        ...pkg.peerDependencies,
      }),
    );
    const sourceRequire = createRequire(manifestFile);
    const dependencies = [];
    for (const name of names) {
      if (isBuiltin(name) && (name.startsWith("node:") || name.includes("/")))
        continue;
      if (
        !/^(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+$/.test(name) ||
        name.split("/").some((part) => part === "." || part === "..")
      )
        throw new Error("Invalid plugin dependency name");

      let dependency;
      const lookup = isBuiltin(name) ? `${name}/package.json` : name;
      for (const parent of sourceRequire.resolve.paths(lookup) ?? []) {
        const candidate = resolve(parent, name);
        // Ignore locations outside the prepared installation, including host modules.
        if (!isInside(candidate)) continue;
        try {
          await readFile(join(candidate, "package.json"));
          dependency = await realpath(candidate);
          assertInside(dependency);
          break;
        } catch (error) {
          if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
        }
      }

      const optional =
        pkg.optionalDependencies?.[name] ||
        pkg.peerDependenciesMeta?.[name]?.optional;
      if (!dependency && !optional && !isBuiltin(name))
        throw new Error(`Prepared plugin dependency missing: ${name}`);
      if (dependency) {
        pending.add(dependency);
        dependencies.push({ name, lookup, directory: dependency });
      }

      // A different version, peer variant, or missing optional forbids hoisting this name.
      const candidate = shared.get(name);
      if (candidate) {
        candidate.uses += 1;
        if (candidate.directory !== dependency) candidate.directory = undefined;
      } else {
        shared.set(name, { uses: 1, directory: dependency });
      }
    }
    packages.set(directory, dependencies);
  }
  return { packages, shared };
}

/** Turn a prepared pnpm package into an ordinary, relocatable Node package. */
export async function materializePackage(source, destination, installation) {
  const boundary = await realpath(installation);
  const root = await realpath(source);
  const { packages, shared } = await preparedPackages(root, boundary);
  const outputRoot = resolve(destination);
  const copies = new Map([[outputRoot, root]]);
  for (const [name, { uses, directory }] of shared) {
    if (uses > 1 && directory)
      copies.set(join(outputRoot, "node_modules", name), directory);
  }

  // Reserve every sibling before visiting descendants so a later placement cannot shadow a lookup.
  for (const [output, directory] of copies) {
    const targetRequire = createRequire(join(output, "package.json"));
    for (const edge of packages.get(directory)) {
      const existing = (targetRequire.resolve.paths(edge.lookup) ?? [])
        .map((parent) => copies.get(resolve(parent, edge.name)))
        .find(Boolean);
      if (existing !== edge.directory)
        copies.set(join(output, "node_modules", edge.name), edge.directory);
    }
  }
  for (const [output, directory] of copies) {
    await cp(directory, output, {
      recursive: true,
      dereference: true,
      filter: (path) => path !== join(directory, "node_modules"),
    });
  }
}
