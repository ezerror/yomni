import { profileStartup } from "../infrastructure/startup-profile";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  lstat,
  rm,
  readdir,
  realpath,
  symlink,
} from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { z } from "zod";
import { hostCompatibilityIssues, minimumHostVersion } from "@yomni/contracts";
import {
  importOfflineInstallation,
  readPluginInstallation,
  currentInstallationRuntime,
  type PluginInstallationRuntime,
} from "./packages/offline-installation";
import { packageDigest } from "./packages/package-digest";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const lockSchema = z
  .object({
    format: z.literal(2),
    plugins: z.array(
      z
        .object({
          id: z.string().min(1),
          version: z.string().regex(/^\d+\.\d+\.\d+(?:[-+].+)?$/),
          directory: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
          package: z.string().regex(/^[a-zA-Z0-9_.-]+\.yomni\.tgz$/),
          packageName: z
            .string()
            .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/),
          sha256: hash,
          generation: hash,
          platform: z.string().min(1),
          arch: z.string().min(1),
          modules: z.string().min(1),
          source: z
            .object({
              repository: z.string(),
              directory: z.string().optional(),
              commit: z.string(),
              dirty: z.boolean(),
            })
            .strict(),
        })
        .strict(),
    ),
  })
  .strict();
type BundledPluginLock = z.infer<typeof lockSchema>;

export function parseBundledPluginLock(value: unknown): BundledPluginLock {
  const lock = lockSchema.parse(value);
  for (const key of ["id", "directory", "package"] as const)
    if (
      new Set(lock.plugins.map((x) => x[key].toLowerCase())).size !==
      lock.plugins.length
    )
      throw new Error(`Duplicate bundled plugin ${key}`);
  return lock;
}

export async function readBundledPluginLock(root: string) {
  return parseBundledPluginLock(
    JSON.parse(await readFile(join(root, "lock.json"), "utf8")),
  );
}
/** Same offline receipt/tree verification at startup and during product assembly.
 * Only build tools pass a target runtime explicitly; desktop startup uses its actual runtime.
 */
const cacheOperations = new Map<string, Promise<unknown>>();
export async function unpackBundledPlugins(
  packageRoot: string,
  cacheInput: string,
  hostVersion: string,
  ids?: readonly string[],
  runtime: PluginInstallationRuntime = currentInstallationRuntime(),
  lock?: BundledPluginLock,
) {
  const key = resolve(cacheInput);
  const operation = (cacheOperations.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(async () =>
      unpack(
        packageRoot,
        cacheInput,
        hostVersion,
        ids,
        runtime,
        lock ?? (await readBundledPluginLock(packageRoot)),
      ),
    );
  cacheOperations.set(key, operation);
  try {
    return await operation;
  } finally {
    if (cacheOperations.get(key) === operation) cacheOperations.delete(key);
  }
}
async function unpack(
  packageRoot: string,
  cacheInput: string,
  hostVersion: string,
  ids: readonly string[] | undefined,
  runtime: PluginInstallationRuntime,
  lock: BundledPluginLock,
) {
  const selected = ids
    ? lock.plugins.filter((x) => ids.includes(x.id))
    : lock.plugins;
  for (const id of ids ?? [])
    if (!selected.some((x) => x.id === id))
      throw new Error(`Bundled plugin is missing: ${id}`);
  await mkdir(cacheInput, { recursive: true });
  const cache = await realpath(cacheInput);
  const installations = join(cache, "installations");
  await mkdir(installations, { recursive: true });
  if ((await realpath(installations)) !== resolve(installations))
    throw new Error("Invalid bundled installation cache");
  const roots = new Map<string, string>();
  const prepare = async (item: (typeof selected)[number]) => {
    if (
      item.platform !== runtime.platform ||
      item.arch !== runtime.arch ||
      item.modules !== runtime.modules
    )
      throw new Error(`Bundled plugin runtime mismatch: ${item.id}`);
    const archive = join(packageRoot, item.package),
      metadata = await lstat(archive);
    if (
      !metadata.isFile() ||
      metadata.isSymbolicLink() ||
      packageDigest(await readFile(archive)) !== item.sha256
    )
      throw new Error(`Bundled package digest mismatch: ${item.id}`);
    const directory = join(installations, item.generation);
    const existing = await lstat(directory).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (existing && (!existing.isDirectory() || existing.isSymbolicLink()))
      throw new Error("Invalid bundled installation directory");
    const value = existing
      ? await readPluginInstallation(directory, item.generation, runtime)
      : await importOfflineInstallation(archive, item, installations, runtime);
    if (
      !value.ready ||
      value.receipt.id !== item.id ||
      value.receipt.version !== item.version ||
      value.receipt.packageName !== item.packageName
    )
      throw new Error(
        `Bundled package identity/preparation mismatch: ${item.id}`,
      );
    const issues = hostCompatibilityIssues(value.manifest);
    if (issues.length) throw new Error(issues.join("; "));
    const minimum = minimumHostVersion(value.manifest.requiresHost ?? {})
        .split(".")
        .map(Number),
      actual = hostVersion.split(".").map(Number);
    const difference =
      actual.map((n, i) => n - minimum[i]!).find((n) => n !== 0) ?? 0;
    if (difference < 0)
      throw new Error(`Incompatible bundled plugin: ${item.id}`);
    roots.set(
      item.directory,
      await realpath(join(directory, "node_modules", item.packageName)),
    );
  };
  // Bound disk work while avoiding serial extraction of independent packages.
  // Drain all workers before reporting a failure, so no writes outlive startup.
  let next = 0;
  const workers = Array.from(
    { length: Math.min(3, selected.length) },
    async () => {
      while (next < selected.length) {
        const item = selected[next++]!;
        await profileStartup("bundled.prepare", () => prepare(item), {
          pluginId: item.id,
        });
      }
    },
  );
  const results = await Promise.allSettled(workers);
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  const key = packageDigest(
      JSON.stringify(selected.map((x) => [x.id, x.sha256])),
    ),
    target = join(cache, key);
  const verify = async () => {
    const stat = await lstat(target);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Invalid bundled cache directory");
    if (
      JSON.stringify((await readdir(target)).sort()) !==
      JSON.stringify([...roots.keys()].sort())
    )
      throw new Error("Unexpected bundled cache entries");
    for (const [name, root] of roots)
      if ((await realpath(join(target, name))) !== root)
        throw new Error("Bundled package binding changed");
  };
  const existing = await lstat(target).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (!existing) {
    const staging = await mkdtemp(join(cache, "staging-"));
    try {
      for (const [name, root] of roots)
        await symlink(
          root,
          join(staging, name),
          process.platform === "win32" ? "junction" : "dir",
        );
      await rename(staging, target).catch(async (e) => {
        if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(e.code)) throw e;
        await verify();
      });
    } finally {
      const checked = relative(cache, staging);
      if (!checked || checked.startsWith("..") || isAbsolute(checked))
        throw new Error("Unsafe bundled staging cleanup");
      await rm(staging, { recursive: true, force: true });
    }
  }
  await verify();
  return target;
}
