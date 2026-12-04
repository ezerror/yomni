import { cp, readFile, readdir, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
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

// Include every file in the comparison, including export conditions, licenses,
// declarations and data. Links and special entries keep their private package.
async function packageDigest(directory) {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  if (entries.some((entry) => !entry.isFile() && !entry.isDirectory())) return;
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .sort();
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .sort();
  const digest = createHash("sha256").update(JSON.stringify(directories));
  for (let start = 0; start < files.length; start += 24) {
    const group = files.slice(start, start + 24);
    const hashes = await Promise.all(
      group.map(async (file) =>
        createHash("sha256")
          .update(await readFile(join(directory, file)))
          .digest("hex"),
      ),
    );
    for (let index = 0; index < group.length; index++)
      digest.update(JSON.stringify([group[index], hashes[index]]));
  }
  return digest.digest("hex");
}

/** Only the packaged host supplies this dependency. Ordinary plugin installs remain self-contained. */
export async function sharedBundledZod(hostModules) {
  const host = join(hostModules, "zod");
  let manifest;
  try {
    if (relative(host, await realpath(host))) return;
    manifest = JSON.parse(await readFile(join(host, "package.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (
    manifest.name !== "zod" ||
    Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    }).length
  )
    return;
  const hostDigest = await packageDigest(host);
  if (!hostDigest) return;
  const known = new Map();
  return async (directory) => {
    if (!known.has(directory))
      known.set(directory, await packageDigest(directory));
    return known.get(directory) === hostDigest;
  };
}

/** Turn a prepared pnpm package into an ordinary, relocatable Node package. */
export async function materializePackage(
  source,
  destination,
  installation,
  matchesHostZod,
) {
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
    if (
      output === join(outputRoot, "node_modules", "zod") &&
      (await matchesHostZod?.(directory))
    )
      continue;
    await cp(directory, output, {
      recursive: true,
      dereference: true,
      filter: (path) => path !== join(directory, "node_modules"),
    });
  }
}
