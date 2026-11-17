import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { minimumHostVersion, type PluginMarketEntry } from "@yomni/contracts";
import { parsePluginPackage } from "@yomni/plugin-host";

/** A repository is a distribution source, independent of plugin identity or npm publication. */
export function githubRepository(value: string): string {
  const repository = value
    .trim()
    .replace(/^github:/i, "")
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\/$/, "")
    .replace(/\.git$/, "");
  if (
    !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(repository) ||
    repository.split("/").some((part) => part === "." || part === "..")
  )
    throw new Error("Enter a GitHub repository URL or owner/repository");
  return repository.toLowerCase();
}

const releaseSchema = z
  .object({
    format: z.literal(1),
    package: z.unknown(),
    declaration: z.unknown(),
    asset: z
      .object({
        name: z.string().regex(/^[A-Za-z0-9@_.-]+\.tgz$/),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]+={0,2}$/),
        bytes: z.number().int().positive(),
        platforms: z.array(z.string()).nonempty().default(["any"]),
      })
      .strict(),
  })
  .strict();

export function parseGithubPluginRelease(input: unknown) {
  const release = releaseSchema.parse(input);
  return {
    ...release,
    ...parsePluginPackage(release.package, release.declaration),
  };
}

/** GitHub assets redirect to signed CDN URLs; no cookies or registry credentials are sent. */
async function download(
  url: string,
  signal: AbortSignal,
  request: typeof fetch,
): Promise<Buffer> {
  for (let redirects = 0; redirects <= 8; redirects++) {
    signal.throwIfAborted();
    const target = new URL(url);
    if (target.protocol !== "https:" || target.username || target.password)
      throw new Error(
        "GitHub plugin downloads require HTTPS without credentials",
      );
    const response = await request(target, {
      signal,
      redirect: "manual",
      credentials: "omit",
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location)
        throw new Error("GitHub download redirect is missing its destination");
      url = new URL(location, target).href;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GitHub plugin request failed (${response.status})`);
    }
    return Buffer.from(await response.arrayBuffer());
  }
  throw new Error("Too many GitHub download redirects");
}

export class GithubPluginCatalog {
  constructor(
    private readonly root: string,
    private readonly request: typeof fetch = fetch,
  ) {}

  async resolve(
    repositoryInput: string,
    registry: string,
    signal: AbortSignal,
  ): Promise<PluginMarketEntry> {
    const repository = githubRepository(repositoryInput);
    const release = JSON.parse(
      (
        await download(
          `https://api.github.com/repos/${repository}/releases/latest`,
          signal,
          this.request,
        )
      ).toString("utf8"),
    );
    if (
      release.draft ||
      release.prerelease ||
      typeof release.tag_name !== "string" ||
      !Array.isArray(release.assets)
    )
      throw new Error("A published stable GitHub plugin release is required");
    const base = `https://github.com/${repository}/releases/download/${encodeURIComponent(release.tag_name)}/`;
    const asset = (name: string) => {
      const matches = release.assets.filter(
        (item: { name?: string }) => item.name === name,
      );
      const canonical =
        matches.length === 1
          ? new URL(matches[0].browser_download_url)
          : undefined;
      if (canonical)
        canonical.pathname = canonical.pathname.replace(
          /^\/([^/]+)\/([^/]+)\//,
          (_match, owner: string, repo: string) =>
            `/${owner.toLowerCase()}/${repo.toLowerCase()}/`,
        );
      if (
        matches.length !== 1 ||
        canonical?.href !== base + encodeURIComponent(name)
      )
        throw new Error(
          "GitHub plugin release asset is missing or belongs to another release",
        );
      return matches[0];
    };
    const metadataAsset = asset("plugin-release.json");
    const metadata = parseGithubPluginRelease(
      JSON.parse(
        (
          await download(
            metadataAsset.browser_download_url,
            signal,
            this.request,
          )
        ).toString("utf8"),
      ),
    );
    const tarball = asset(metadata.asset.name);
    if (tarball.size !== metadata.asset.bytes)
      throw new Error(
        "GitHub plugin archive size differs from its release metadata",
      );
    signal.throwIfAborted();
    return {
      packageName: metadata.package.name,
      registry,
      integrity: metadata.asset.integrity,
      manifest: metadata.manifest,
      url: tarball.browser_download_url,
      sha256: metadata.asset.sha256,
      bytes: metadata.asset.bytes,
      minHostVersion: minimumHostVersion(metadata.manifest.requiresHost ?? {}),
      platforms: metadata.asset.platforms,
      notes: typeof release.body === "string" ? release.body : "",
      github: { repository, tag: release.tag_name, asset: metadata.asset.name },
    };
  }

  async archive(
    entry: PluginMarketEntry,
    signal: AbortSignal,
  ): Promise<string> {
    const directory = join(this.root, "downloads");
    await mkdir(directory, { recursive: true });
    const file = join(directory, entry.sha256 + ".tgz");
    const verify = (bytes: Buffer) => {
      if (
        bytes.length !== entry.bytes ||
        createHash("sha256").update(bytes).digest("hex") !== entry.sha256 ||
        "sha512-" + createHash("sha512").update(bytes).digest("base64") !==
          entry.integrity
      )
        throw new Error(
          "GitHub plugin archive integrity mismatch; refresh the catalog and retry",
        );
    };
    const cached = await readFile(file).catch(
      (cause: NodeJS.ErrnoException) => {
        if (cause.code !== "ENOENT") throw cause;
        return undefined;
      },
    );
    if (cached) {
      verify(cached);
      return file;
    }
    const bytes = await download(entry.url, signal, this.request);
    verify(bytes);
    signal.throwIfAborted();
    try {
      await writeFile(file, bytes, { flag: "wx" });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
      verify(await readFile(file));
    }
    return file;
  }
}
