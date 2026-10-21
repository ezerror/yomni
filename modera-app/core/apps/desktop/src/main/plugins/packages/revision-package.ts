import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  rm,
  realpath,
} from "node:fs/promises";
import { join, relative, isAbsolute, resolve, dirname } from "node:path";
import { c } from "tar";
import {
  readRevisionFiles,
  revisionDigest,
  revisionPackage,
} from "../plugin-revisions";
import { PluginInstallationService } from "./plugin-installation-service";
import { packageDigest } from "./installation-tree";
/** Packages validated candidate text without npm hooks or evaluating candidate code. */
export async function prepareRevisionPackage(options: {
  directory: string;
  digest: string;
  root: string;
  registry: string;
  signal: AbortSignal;
}) {
  options.signal.throwIfAborted();
  const files = await readRevisionFiles(options.directory);
  if (revisionDigest(files) !== options.digest)
    throw new Error("Candidate changed before dependency preparation");
  const description = revisionPackage(files);
  await mkdir(options.root, { recursive: true });
  const root = await realpath(options.root),
    staging = await mkdtemp(join(root, ".candidate-"));
  try {
    const source = join(staging, "package");
    await mkdir(source);
    for (const [path, content] of Object.entries(files)) {
      const file = join(source, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, { flag: "wx" });
    }
    const archive = join(staging, "plugin.tgz");
    await c(
      {
        file: archive,
        cwd: staging,
        gzip: true,
        portable: true,
        noMtime: true,
        jobs: 1,
      },
      ["package"],
    );
    const prepared = await new PluginInstallationService(
      root,
      options.registry,
    ).installTarball(
      archive,
      packageDigest(await readFile(archive)),
      options.signal,
      undefined,
      description.package,
    );
    if (!prepared.ready)
      throw new Error(
        "Candidate dependencies require a publisher-prepared package",
      );
    const directory = await realpath(
      join(prepared.directory, "node_modules", prepared.receipt.packageName),
    );
    if (revisionDigest(await readRevisionFiles(directory)) !== options.digest)
      throw new Error("Prepared candidate text changed");
    options.signal.throwIfAborted();
    return directory;
  } finally {
    const checked = relative(resolve(root), staging);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe candidate preparation cleanup");
    await rm(staging, { recursive: true, force: true });
  }
}
