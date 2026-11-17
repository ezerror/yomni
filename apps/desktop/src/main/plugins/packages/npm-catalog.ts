import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  lstat,
  rm,
} from "node:fs/promises";
import { join, relative, isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  minimumHostVersion,
  type PluginMarketEntry,
  type PluginMarketSource,
} from "@yomni/contracts";
import { fetchNpmPlugin } from "./npm-source";
import { inspectNpmTarball } from "./npm-tarball";
import { packageDigest } from "./package-digest";
import { githubRepository } from "./github-catalog";
const namePattern = "(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*";
const selectorPattern = new RegExp(
  `^(${namePattern})(?:@([0-9]+\\.[0-9]+\\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?))?$`,
);
export function npmPluginSelector(value: string) {
  const match = selectorPattern.exec(value.trim());
  if (!match || match[1]!.length > 214)
    throw new Error("Enter an npm package name or exact package@version");
  return { name: match[1]!, version: match[2] };
}
const registry = z.string().transform((value) => {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[\r\n]/.test(value)
  )
    throw new Error("Plugin registry requires HTTPS without credentials");
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
});
export const marketSourceSchema = z
  .object({
    registry,
    packages: z.array(
      z.string().refine((value) => {
        try {
          npmPluginSelector(value);
          return true;
        } catch {
          return false;
        }
      }),
    ),
    autoUpdate: z.boolean().optional(),
    repositories: z.array(z.string().transform(githubRepository)).optional(),
  })
  .strict();

/** Npm discovery inspects data only. Installation and activation belong to other services. */
export class NpmPluginCatalog {
  constructor(
    private readonly root: string,
    private readonly request: typeof fetch = fetch,
  ) {}
  async resolve(
    selector: string,
    source: PluginMarketSource,
    signal: AbortSignal,
  ): Promise<PluginMarketEntry> {
    const selected = npmPluginSelector(selector),
      fetched = await fetchNpmPlugin(
        selected.name,
        selected.version,
        source.registry,
        signal,
        this.request,
      );
    await mkdir(this.root, { recursive: true });
    const directory = await mkdtemp(join(resolve(this.root), ".inspect-"));
    try {
      const archive = join(directory, "plugin.tgz");
      await writeFile(archive, fetched.archive, { flag: "wx" });
      const inspected = await inspectNpmTarball(
        archive,
        fetched.sha256,
        join(directory, "package"),
      );
      if (JSON.stringify(inspected.package) !== JSON.stringify(fetched.package))
        throw new Error("Registry and archive package metadata differ");
      signal.throwIfAborted();
      const downloads = join(this.root, "downloads");
      await mkdir(downloads, { recursive: true });
      const cached = join(downloads, fetched.sha256 + ".tgz");
      try {
        await writeFile(cached, fetched.archive, { flag: "wx" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        await this.archive(fetched.sha256);
      }
      return {
        packageName: inspected.package.name,
        registry: source.registry,
        integrity: fetched.integrity,
        manifest: inspected.manifest,
        url: fetched.url,
        sha256: fetched.sha256,
        bytes: fetched.archive.length,
        minHostVersion: minimumHostVersion(
          inspected.manifest.requiresHost ?? {},
        ),
        platforms: ["any"],
        notes: inspected.package.description ?? "",
      };
    } finally {
      const checked = relative(resolve(this.root), directory);
      if (!checked || checked.startsWith("..") || isAbsolute(checked))
        throw new Error("Unsafe package inspection cleanup");
      await rm(directory, { recursive: true, force: true });
    }
  }
  async archive(sha256: string) {
    if (!/^[a-f0-9]{64}$/.test(sha256))
      throw new Error("Invalid plugin archive digest");
    const file = join(this.root, "downloads", sha256 + ".tgz"),
      metadata = await lstat(file);
    if (
      !metadata.isFile() ||
      metadata.isSymbolicLink() ||
      packageDigest(await readFile(file)) !== sha256
    )
      throw new Error("Cached npm archive integrity mismatch");
    return file;
  }
}
