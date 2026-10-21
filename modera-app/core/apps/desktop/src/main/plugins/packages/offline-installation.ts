import { lstat, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { c } from "tar";
import { z } from "zod";
import { extractRegularArchive, installationPath } from "./npm-tarball";
import {
  installationTree,
  packageDigest,
  restoreInstallationLinks,
} from "./installation-tree";
import { inspectPluginPackage } from "./inspect-package";

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const path = z.string().refine((value) => {
  try {
    installationPath(value);
    return true;
  } catch {
    return false;
  }
});
const fileSchema = z.union([
  z.object({ path, sha256, executable: z.boolean() }).strict(),
  z.object({ path, target: path }).strict(),
]);
const receiptSchema = z
  .object({
    format: z.literal(2),
    id: z.string().min(1).max(120),
    packageName: z
      .string()
      .max(214)
      .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/),
    version: z.string().min(1).max(120),
    npmSha256: sha256,
    pnpm: z.string().max(40),
    platform: z.string().max(40),
    arch: z.string().max(40),
    modules: z.string().max(40),
    lockSha256: sha256,
    files: z.array(fileSchema).min(1).max(100_000),
    blockedScripts: z.array(z.string().max(400)).max(1000),
  })
  .strict();

export async function verifyPluginInstallation(
  directory: string,
  generation: string,
) {
  const text = await readFile(join(directory, "receipt.json"));
  if (text.length > 24 * 1024 * 1024 || packageDigest(text) !== generation)
    throw new Error("Plugin installation receipt integrity mismatch");
  const receipt = receiptSchema.parse(JSON.parse(text.toString("utf8")));
  if (
    receipt.platform !== process.platform ||
    receipt.arch !== process.arch ||
    receipt.modules !== process.versions.modules
  )
    throw new Error("Plugin installation runtime mismatch");
  const seen = new Set<string>();
  for (const file of receipt.files) {
    const key = file.path.toLowerCase();
    if (seen.has(key) || file.path === "receipt.json" || file.path === ".npmrc")
      throw new Error("Duplicate or reserved installation file");
    seen.add(key);
  }
  for (const link of receipt.files.filter((file) => "target" in file))
    if (receipt.files.some((file) => file.path.startsWith(link.path + "/")))
      throw new Error("Installation link cannot contain archive entries");
  if (
    JSON.stringify(await installationTree(directory)) !==
    JSON.stringify(receipt.files)
  )
    throw new Error("Plugin installation content changed");
  if (
    packageDigest(await readFile(join(directory, "pnpm-lock.yaml"))) !==
    receipt.lockSha256
  )
    throw new Error("Plugin dependency lock changed");
  if (
    packageDigest(await readFile(join(directory, "sources/plugin.tgz"))) !==
    receipt.npmSha256
  )
    throw new Error("Plugin npm source changed");
  const inspected = await inspectPluginPackage(
    join(directory, "node_modules", receipt.packageName),
  );
  if (
    receipt.id !== inspected.package.pal.id ||
    receipt.version !== inspected.package.version ||
    receipt.packageName !== inspected.package.name
  )
    throw new Error("Plugin receipt identity mismatch");
  return {
    receipt,
    manifest: inspected.manifest,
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
  const { receipt } = await verifyPluginInstallation(directory, generation);
  await c(
    {
      file: output,
      cwd: directory,
      gzip: true,
      portable: true,
      noMtime: true,
      noDirRecurse: true,
    },
    [
      "receipt.json",
      ...receipt.files
        .filter((file) => "sha256" in file)
        .map((file) => file.path),
    ],
  );
  return {
    sha256: packageDigest(await readFile(output)),
    generation,
    id: receipt.id,
    version: receipt.version,
  };
}

export async function importOfflineInstallation(
  file: string,
  expected: { sha256: string; generation: string },
  rootInput: string,
) {
  if (
    (await lstat(file)).size > 512 * 1024 * 1024 ||
    packageDigest(await readFile(file)) !== expected.sha256
  )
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
    if (
      text.length > 24 * 1024 * 1024 ||
      packageDigest(text) !== expected.generation
    )
      throw new Error("Offline plugin receipt integrity mismatch");
    const receipt = receiptSchema.parse(JSON.parse(text.toString("utf8")));
    if (
      receipt.files.some(
        (entry) =>
          "target" in entry &&
          receipt.files.some((other) =>
            other.path.startsWith(entry.path + "/"),
          ),
      )
    )
      throw new Error("Offline link ancestor forbidden");
    // Move before creating Windows junctions, whose targets are absolute.
    const proposed = join(root, expected.generation);
    await rename(directory, proposed);
    destination = proposed;
    await restoreInstallationLinks(destination, receipt.files);
    const verified = await verifyPluginInstallation(
      destination,
      expected.generation,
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
