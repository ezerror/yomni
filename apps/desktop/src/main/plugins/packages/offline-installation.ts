import { isDeepStrictEqual } from "node:util";
import { profileStartup } from "../../infrastructure/startup-profile";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { c } from "tar";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { extractRegularArchive, installationPath } from "./npm-tarball";
import {
  scanInstallationLayout,
  restoreInstallationLinks,
  assertLinkLayout,
} from "./installation-layout";
import { packageDigest } from "./package-digest";
import { inspectPluginPackage } from "./inspect-package";

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export interface PluginInstallationRuntime {
  platform: string;
  arch: string;
  modules: string;
}
export const currentInstallationRuntime = (): PluginInstallationRuntime => ({
  platform: process.platform,
  arch: process.arch,
  modules: process.versions.modules,
});
const path = z.string().refine((value) => {
  try {
    installationPath(value);
    return true;
  } catch {
    return false;
  }
});
const linkSchema = z.object({ path, target: path }).strict();
const receiptSchema = z
  .object({
    format: z.literal(3),
    id: z.string().min(1),
    packageName: z
      .string()
      .max(214)
      .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/),
    version: z.string().min(1),
    npmSha256: sha256,
    pnpm: z.string(),
    platform: z.string(),
    arch: z.string(),
    modules: z.string(),
    lockSha256: sha256,
    links: z.array(linkSchema),
    manifest: z.record(z.unknown()),
    blockedScripts: z.array(z.string()),
  })
  .strict();

/** Read the installation record and validate its identity/runtime, never rescan dependencies. */
export async function readPluginInstallation(
  directory: string,
  generation: string,
  runtime = currentInstallationRuntime(),
) {
  const receiptFile = join(directory, "receipt.json"),
    info = await lstat(receiptFile);
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error("Invalid plugin installation receipt");
  const text = await profileStartup("installation.receipt-read", () =>
    readFile(receiptFile),
  );
  if (packageDigest(text) !== generation)
    throw new Error("Plugin installation receipt integrity mismatch");
  const receipt = await profileStartup("installation.receipt-parse", () =>
    receiptSchema.parse(JSON.parse(text.toString("utf8"))),
  );
  if (
    receipt.platform !== runtime.platform ||
    receipt.arch !== runtime.arch ||
    receipt.modules !== runtime.modules
  )
    throw new Error("Plugin installation runtime mismatch");
  assertLinkLayout(receipt.links);
  const packageRoot = await realpath(join(directory, "node_modules", receipt.packageName));
  const inspected = await inspectPluginPackage(packageRoot);
  if (
    !isDeepStrictEqual(
      JSON.parse(JSON.stringify(inspected.manifest)),
      receipt.manifest,
    )
  )
    throw new Error("Plugin installation declaration changed");
  if (
    receipt.id !== inspected.package.yomni.id ||
    receipt.version !== inspected.package.version ||
    receipt.packageName !== inspected.package.name
  )
    throw new Error("Plugin receipt identity mismatch");
  return {
    receipt,
    manifest: inspected.manifest,
    inspected,
    packageRoot,
    directory,
    generation,
    ready: !receipt.blockedScripts.length,
  };
}

/** Transport an already prepared installation. Symlinks are reconstructed from validated data. */
export async function packOfflineInstallation(
  directory: string,
  generation: string,
  output: string,
) {
  const { receipt } = await readPluginInstallation(directory, generation);
  const layout = await scanInstallationLayout(directory);
  const pending = `${output}.pending-${randomUUID()}`;
  try {
    await c(
      {
        file: pending,
        cwd: directory,
        gzip: true,
        portable: true,
        noMtime: true,
        noDirRecurse: true,
        // Concurrent long-path entries can stall tar's gzip writer on Windows.
        // Serialize entry reads for reliable Windows archive preparation.
        jobs: 1,
      },
      ["receipt.json", ...layout.files],
    );
    const sha256 = packageDigest(await readFile(pending));
    await rename(pending, output);
    return {
      sha256,
      generation,
      id: receipt.id,
      version: receipt.version,
    };
  } finally {
    await rm(pending, { force: true });
  }
}

export async function importOfflineInstallation(
  file: string,
  expected: { sha256: string; generation: string },
  rootInput: string,
  runtime = currentInstallationRuntime(),
) {
  if (packageDigest(await readFile(file)) !== expected.sha256)
    throw new Error("Offline plugin archive integrity mismatch");
  sha256.parse(expected.generation);
  await mkdir(rootInput, { recursive: true });
  const root = await resolve(rootInput);
  const staging = await mkdtemp(join(root, ".offline-"));
  let destination: string | undefined;
  let complete = false;
  try {
    const directory = join(staging, "installation");
    await extractRegularArchive(file, directory);
    const text = await readFile(join(directory, "receipt.json"));
    if (packageDigest(text) !== expected.generation)
      throw new Error("Offline plugin receipt integrity mismatch");
    const receipt = await profileStartup("installation.receipt-parse", () =>
      receiptSchema.parse(JSON.parse(text.toString("utf8"))),
    );
    assertLinkLayout(receipt.links);
    // Move before creating Windows junctions, whose targets are absolute.
    const proposed = join(root, expected.generation);
    await rename(directory, proposed);
    destination = proposed;
    await restoreInstallationLinks(destination, receipt.links);
    const verified = await readPluginInstallation(
      destination,
      expected.generation,
      runtime,
    );
    complete = true;
    return verified;
  } finally {
    const inside = relative(root, staging);
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unsafe offline cleanup");
    await rm(staging, { recursive: true, force: true });
    if (destination && !complete) {
      const path = relative(root, destination);
      if (!/^[a-f0-9]{64}$/.test(path))
        throw new Error("Unsafe offline installation cleanup");
      await rm(destination, { recursive: true, force: true });
    }
  }
}
