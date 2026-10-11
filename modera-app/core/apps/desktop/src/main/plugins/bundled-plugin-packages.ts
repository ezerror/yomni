import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  rename,
  lstat,
  rm,
  readdir,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { z } from "zod";
import {
  decodePackage,
  digest,
  readPackageTree,
  safePackagePath,
  treeDigest,
} from "./plugin-package";

const lockSchema = z
  .object({
    format: z.literal(1),
    plugins: z
      .array(
        z
          .object({
            id: z.string().min(1),
            version: z.string().regex(/^\d+\.\d+\.\d+$/),
            directory: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
            package: z.string().regex(/^[a-zA-Z0-9_.-]+\.moderax$/),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
            source: z
              .object({
                repository: z.string(),
                commit: z.string(),
                dirty: z.boolean(),
              })
              .optional(),
          })
          .strict(),
      )
      .max(1000),
  })
  .strict();

export async function readBundledPluginLock(root: string) {
  const lock = lockSchema.parse(
    JSON.parse(await readFile(join(root, "lock.json"), "utf8")),
  );
  for (const key of ["id", "directory", "package"] as const) {
    if (
      new Set(lock.plugins.map((item) => item[key].toLowerCase())).size !==
      lock.plugins.length
    )
      throw new Error(`Duplicate bundled plugin ${key}`);
  }
  return lock;
}

function compare(a: string, b: string) {
  const left = a.split(".").map(Number),
    right = b.split(".").map(Number);
  for (let i = 0; i < 3; i++)
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  return 0;
}

/** Decode the same .moderax format used by the market; never evaluate plugin code. */
export async function unpackBundledPlugins(
  packageRoot: string,
  cache: string,
  hostVersion: string,
  ids?: readonly string[],
) {
  const lock = await readBundledPluginLock(packageRoot);
  const selected = ids
    ? lock.plugins.filter((item) => ids.includes(item.id))
    : lock.plugins;
  for (const id of ids ?? [])
    if (!selected.some((item) => item.id === id))
      throw new Error(`Bundled plugin is missing: ${id}`);
  const decoded: {
    item: (typeof selected)[number];
    value: ReturnType<typeof decodePackage>;
  }[] = [];
  for (const item of selected) {
    const file = join(packageRoot, safePackagePath(item.package));
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024)
      throw new Error("Invalid bundled package file");
    const bytes = await readFile(file);
    if (digest(bytes) !== item.sha256)
      throw new Error(`Bundled package digest mismatch: ${item.id}`);
    const value = decodePackage(bytes);
    if (
      value.manifest.id !== item.id ||
      value.manifest.version !== item.version
    )
      throw new Error(`Bundled package identity mismatch: ${item.id}`);
    const compatibility = value.compatibility;
    if (
      compare(hostVersion, compatibility.minHostVersion) < 0 ||
      compare(hostVersion, compatibility.maxHostVersion) >= 0 ||
      !compatibility.platforms.some(
        (platform) => platform === "any" || platform === process.platform,
      )
    )
      throw new Error(`Incompatible bundled plugin: ${item.id}`);
    for (const renderer of Object.values(value.manifest.hostRenderers ?? {})) {
      if (!value.files[safePackagePath(`${renderer.root}/${renderer.entry}`)])
        throw new Error(`Missing bundled renderer: ${item.id}`);
    }
    decoded.push({ item, value });
  }
  const key = digest(
    JSON.stringify(selected.map((item) => [item.id, item.sha256])),
  );
  const target = join(cache, key);
  const verify = async () => {
    const rootStat = await lstat(target);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
      throw new Error("Invalid bundled cache directory");
    if (
      JSON.stringify((await readdir(target)).sort()) !==
      JSON.stringify(selected.map((item) => item.directory).sort())
    )
      throw new Error("Unexpected bundled cache entries");
    for (const { item, value } of decoded) {
      const root = join(target, item.directory);
      const stat = await lstat(root);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        treeDigest(await readPackageTree(root)) !== value.treeDigest
      )
        throw new Error(`Bundled cache content changed: ${item.id}`);
    }
  };
  const existing = await lstat(target).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!existing) {
    await mkdir(cache, { recursive: true });
    const staging = await mkdtemp(join(cache, "staging-"));
    try {
      for (const { item, value } of decoded) {
        for (const [path, bytes] of Object.entries(value.files)) {
          const file = join(staging, item.directory, path);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, bytes, { flag: "wx" });
        }
      }
      await rename(staging, target).catch(async (error) => {
        if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
        await verify();
      });
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  await verify();
  return target;
}
