import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { PluginMarketEntry } from "@modera/contracts";
import { parsePluginManifest } from "@modera/plugin-host";
import { download } from "./plugin-market";
import { PACKAGE_LIMIT } from "./plugin-package";
const exec = promisify(execFile);
export const repositorySchema = z
  .string()
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
export function repositoryName(input: string) {
  const repository = repositorySchema
    .parse(
      input
        .trim()
        .replace(/^https:\/\/github\.com\//, "")
        .replace(/\.git$/, "")
        .replace(/\/$/, ""),
    )
    .toLowerCase();
  return repository === "modera-ai/plugin-workspace"
    ? "modera-ai/plugin-filesystem"
    : repository;
}
function apiPath(url: string) {
  const value = new URL(url);
  if (
    value.origin !== "https://api.github.com" ||
    value.username ||
    value.password ||
    value.hash
  )
    throw new Error("Invalid GitHub API address");
  return value.pathname.slice(1) + value.search;
}
/** Private repositories use the user's existing gh login; public users need no credentials. */
export async function githubDownload(
  url: string,
  limit: number,
  request: typeof fetch = fetch,
  binary = false,
): Promise<Buffer> {
  const endpoint = apiPath(url);
  try {
    return await download(
      url,
      limit,
      false,
      binary
        ? (((input, options) =>
            request(input, {
              ...options,
              headers: { Accept: "application/octet-stream" },
            })) as typeof fetch)
        : request,
    );
  } catch (cause) {
    if (!/HTTP [()]?(401|403|404)/.test(String(cause))) throw cause;
    try {
      const result = await exec(
        process.env.MODERA_GH_COMMAND || "gh",
        [
          "api",
          endpoint,
          "-H",
          `Accept: ${binary ? "application/octet-stream" : "application/vnd.github+json"}`,
        ],
        {
          encoding: "buffer",
          maxBuffer: limit,
          timeout: 120000,
          windowsHide: true,
        },
      );
      return Buffer.from(result.stdout);
    } catch {
      throw cause;
    }
  }
}
/** Public release assets avoid spending the anonymous API quota on each download. */
export async function githubAssetDownload(
  publicUrl: string,
  apiUrl: string,
  limit: number,
  request: typeof fetch = fetch,
  onProgress?: (received: number) => void,
): Promise<Buffer> {
  const endpoint = apiPath(apiUrl);
  const repo = endpoint.match(
    /^repos\/([^/]+\/[^/]+)\/releases\/assets\/[^/?]+$/,
  )?.[1];
  if (
    !repo ||
    !publicUrl.startsWith(`https://github.com/${repo}/releases/download/`)
  )
    throw new Error("Invalid GitHub release asset address");
  try {
    return await download(publicUrl, limit, false, request, onProgress);
  } catch {
    return githubDownload(apiUrl, limit, request, true);
  }
}
const asset = z.object({
  name: z.string(),
  url: z.string(),
  browser_download_url: z.string(),
  size: z.number().int().nonnegative(),
});
const release = z.object({
  tag_name: z.string().min(1),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(asset).max(100),
});
const releaseDocument = z.object({
  format: z.literal(1),
  repository: z.string(),
  tag: z.string(),
  entries: z
    .array(
      z.object({
        manifest: z.unknown(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        bytes: z.number().int().positive().max(PACKAGE_LIMIT),
        url: z.string(),
        minHostVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
        maxHostVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
        platforms: z.array(z.string()).min(1).max(12),
        notes: z.string().max(6000),
      }),
    )
    .max(100),
});
export async function githubReleaseEntries(
  repository: string,
  request: typeof fetch = fetch,
  tag?: string,
): Promise<PluginMarketEntry[]> {
  const repo = repositoryName(repository);
  if (tag)
    z.string()
      .regex(/^v\d+\.\d+\.\d+$/)
      .max(45)
      .parse(tag);
  // Public latest metadata is served by GitHub Releases without the REST quota.
  // Historical releases still use the API when they differ from stable latest.
  let publicBytes: Buffer | undefined;
  try {
    publicBytes = await download(
      `https://github.com/${repo}/releases/latest/download/plugin-release.json`,
      2 * 1024 * 1024,
      false,
      request,
    );
  } catch {
    /* Private repositories and older release layouts use the authenticated API fallback. */
  }
  if (publicBytes) {
    const document = releaseDocument.parse(
      JSON.parse(publicBytes.toString("utf8")),
    );
    if (document.repository.toLowerCase() !== repo)
      throw new Error("Release repository or tag mismatch");
    z.string()
      .regex(/^v\d+\.\d+\.\d+$/)
      .max(45)
      .parse(document.tag);
    if (!tag || tag === document.tag) {
      const ids = new Set<string>();
      return document.entries.map((item) => {
        const manifest = parsePluginManifest(item.manifest);
        z.string()
          .regex(/^\d+\.\d+\.\d+$/)
          .max(40)
          .parse(manifest.version);
        const [owner] = repo.split("/");
        if (owner === "modera-ai") {
          if (
            !manifest.id.startsWith("modera.") ||
            repo !== `modera-ai/plugin-${manifest.id.slice(7)}`
          )
            throw new Error(
              "Official plugin identity does not match repository",
            );
        } else if (
          !manifest.id.startsWith(`${owner}.`) ||
          manifest.id.startsWith("modera.")
        )
          throw new Error("Plugin namespace must match its GitHub owner");
        if (ids.has(manifest.id))
          throw new Error("Duplicate plugin in release");
        ids.add(manifest.id);
        const url = new URL(item.url);
        const prefix = `https://github.com/${repo}/releases/download/${document.tag}/`;
        const name = item.url.slice(prefix.length);
        if (
          !item.url.startsWith(prefix) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          !/^[a-zA-Z0-9._-]+\.moderax$/.test(name)
        )
          throw new Error("Package must be an asset of the selected release");
        return { ...item, manifest, repository: repo, tag: document.tag };
      });
    }
  }
  const latest = release.parse(
    JSON.parse(
      (
        await githubDownload(
          `https://api.github.com/repos/${repo}/releases/${tag ? "tags/" + encodeURIComponent(tag) : "latest"}`,
          1024 * 1024,
          request,
        )
      ).toString("utf8"),
    ),
  );
  if (tag && latest.tag_name !== tag)
    throw new Error("Requested release tag changed");
  if (latest.draft || latest.prerelease)
    throw new Error("Only stable published releases can be installed");
  const metadata = latest.assets.find(
    (item) => item.name === "plugin-release.json",
  );
  if (
    !metadata ||
    !metadata.url.startsWith(
      `https://api.github.com/repos/${repo}/releases/assets/`,
    ) ||
    metadata.size > 2 * 1024 * 1024
  )
    throw new Error("Missing plugin-release.json");
  const document = releaseDocument.parse(
    JSON.parse(
      (
        await githubAssetDownload(
          metadata.browser_download_url,
          metadata.url,
          2 * 1024 * 1024,
          request,
        )
      ).toString("utf8"),
    ),
  );
  if (
    document.repository.toLowerCase() !== repo ||
    document.tag !== latest.tag_name
  )
    throw new Error("Release repository or tag mismatch");
  const ids = new Set<string>();
  return document.entries.map((item) => {
    const manifest = parsePluginManifest(item.manifest);
    z.string()
      .regex(/^\d+\.\d+\.\d+$/)
      .max(40)
      .parse(manifest.version);
    const [owner] = repo.split("/");
    if (owner === "modera-ai") {
      // Legacy official IDs are bound to their exact organization repository.
      if (
        repo !== `modera-ai/plugin-${manifest.id.replace(/^modera[.-]/, "")}` ||
        !manifest.id.startsWith("modera.")
      )
        throw new Error("Official plugin identity does not match repository");
    } else if (
      !manifest.id.startsWith(`${owner}.`) ||
      manifest.id.startsWith("modera.")
    )
      throw new Error("Plugin namespace must match its GitHub owner");
    if (ids.has(manifest.id)) throw new Error("Duplicate plugin in release");
    ids.add(manifest.id);
    const packageAsset = latest.assets.find(
      (value) =>
        value.browser_download_url === item.url &&
        value.name.endsWith(".moderax"),
    );
    if (
      !packageAsset ||
      packageAsset.size !== item.bytes ||
      !packageAsset.url.startsWith(
        `https://api.github.com/repos/${repo}/releases/assets/`,
      )
    )
      throw new Error("Package must be an asset of the selected release");
    return {
      ...item,
      manifest,
      repository: repo,
      tag: latest.tag_name,
      assetApiUrl: packageAsset.url,
    };
  });
}
export async function discoverGithubPlugins(
  request: typeof fetch = fetch,
): Promise<string[]> {
  const result = z
    .object({ items: z.array(z.object({ full_name: z.string() })).max(100) })
    .parse(
      JSON.parse(
        (
          await githubDownload(
            "https://api.github.com/search/repositories?q=topic%3Amodera-plugin&sort=updated&per_page=100",
            2 * 1024 * 1024,
            request,
          )
        ).toString("utf8"),
      ),
    );
  return result.items.map((item) => repositoryName(item.full_name));
}
