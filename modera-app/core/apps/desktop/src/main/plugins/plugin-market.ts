import { createPublicKey, verify, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  rm,
  stat,
  lstat,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type {
  PluginMarketEntry,
  PluginMarketSource,
  PluginMarketSnapshot,
  PluginPackageRecord,
} from "@modera/contracts";
import {
  HOST_CAPABILITIES,
  hostCompatibilityIssues,
  samePluginApproval,
} from "@modera/contracts";
import {
  githubReleaseEntries,
  discoverGithubPlugins,
  githubDownload,
  repositoryName,
  repositorySchema,
} from "./github-plugin-source";
import { parsePluginManifest } from "@modera/plugin-host";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import type { PluginService } from "./plugin-service";
import { decodePackage, digest, PACKAGE_LIMIT } from "./plugin-package";
import { HostError } from "../infrastructure/host-error";

const semver = z
  .string()
  .regex(/^\d+\.\d+\.\d+$/)
  .max(40);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const marketSourceSchema = z
  .object({
    url: z.string().max(2000),
    publicKey: z.string().max(4000),
    mode: z.enum(["github", "signed"]).optional(),
    repositories: z.array(repositorySchema).max(100).optional(),
    autoUpdate: z.boolean().optional(),
  })
  .strict();
const entrySchema = z
  .object({
    manifest: z.unknown(),
    url: z.string().max(2000),
    sha256: hash,
    bytes: z.number().int().positive().max(PACKAGE_LIMIT),
    minHostVersion: semver,
    maxHostVersion: semver,
    platforms: z.array(z.string().max(40)).min(1).max(12),
    notes: z.string().max(6000),
  })
  .strict();
export function compareVersions(a: string, b: string) {
  const aa = semver.parse(a).split(".").map(Number),
    bb = semver.parse(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i]! - bb[i]!;
  return 0;
}
export function compatible(
  entry: PluginMarketEntry,
  host: string,
  platform: string,
) {
  return (
    compareVersions(host, entry.minHostVersion) >= 0 &&
    compareVersions(host, entry.maxHostVersion) < 0 &&
    (entry.platforms.includes("any") || entry.platforms.includes(platform))
  );
}
/** No credentials or cookies. Loopback HTTP is a test/development option, never a production source. */
function address(value: string, loopback: boolean) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        loopback &&
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      ))
  )
    throw new Error("Market downloads require HTTPS");
  return url.href;
}
export async function download(
  url: string,
  limit: number,
  loopback: boolean,
  request: typeof fetch,
): Promise<Buffer> {
  const signal = AbortSignal.timeout(120_000);
  for (let redirect = 0; redirect < 6; redirect++) {
    const response = await request(address(url, loopback), {
      redirect: "manual",
      credentials: "omit",
      signal,
      headers: { Accept: "application/octet-stream, application/json" },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) throw new Error("Invalid download redirect");
      url = new URL(location, url).href;
      continue;
    }
    if (!response.ok || !response.body)
      throw new Error(`Download failed: HTTP ${response.status}`);
    if (Number(response.headers.get("content-length")) > limit) {
      await response.body.cancel();
      throw new Error("Download too large");
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) throw new Error("Download too large");
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel();
    }
    return Buffer.concat(chunks);
  }
  throw new Error("Too many download redirects");
}
export class PluginMarket {
  private source: PluginMarketSource = { url: "", publicKey: "" };
  private entries: PluginMarketEntry[] = [];
  private fetchedAt: string | undefined;
  private error: string | undefined;
  private pending = false;
  private githubRefresh: Promise<void> | undefined;
  constructor(
    private root: string,
    private plugins: PluginService,
    readonly hostVersion: string,
    private loopback = false,
    private defaults?: string,
    private request: typeof fetch = fetch,
  ) {}
  async initialize() {
    try {
      const fallback = this.defaults
        ? await readJson<PluginMarketSource>(this.defaults, this.source)
        : this.source;
      this.source = marketSourceSchema.parse(
        await readJson(join(this.root, "source.json"), fallback),
      );
      if (
        this.source.mode === undefined &&
        this.source.url ===
          "https://github.com/ezerror/modera-plugins/releases/latest/download/catalog.json" &&
        this.source.publicKey
          .replace(/\s/g, "")
          .includes(
            "MCowBQYDK2VwAyEA6Hc13IAKAC0Q1IuZ5NXTknLY++VFPqKDkXcfZ2Yqxjs=",
          ) &&
        fallback.mode === "github"
      ) {
        this.source = marketSourceSchema.parse(fallback);
        await writeJson(join(this.root, "source.json"), this.source);
      }
      if (this.source.url) {
        address(this.source.url, this.loopback);
        if (this.source.mode !== "github") this.key(this.source.publicKey);
      }
      const cached = await readJson<{
        source: PluginMarketSource;
        envelope: unknown;
        fetchedAt: string;
      } | null>(join(this.root, "catalog.json"), null);
      if (
        cached &&
        JSON.stringify(cached.source) === JSON.stringify(this.source)
      ) {
        try {
          this.entries = this.validate(cached.envelope);
          this.fetchedAt = cached.fetchedAt;
        } catch {
          /* A damaged cache never becomes install authority. */
        }
      }
    } catch (cause) {
      this.source = { url: "", publicKey: "" };
      this.entries = [];
      this.error = `Market settings could not be loaded: ${String(cause)}`;
    }
  }
  private key(value: string) {
    const key = createPublicKey(value);
    if (key.asymmetricKeyType !== "ed25519")
      throw new Error("Market requires an Ed25519 public key");
    return key;
  }
  private validate(input: unknown): PluginMarketEntry[] {
    const envelope = z
      .object({
        payload: z.string().max(8 * 1024 * 1024),
        signature: z.string().max(200),
      })
      .strict()
      .parse(input);
    const payload = Buffer.from(envelope.payload, "base64");
    if (
      !verify(
        null,
        payload,
        this.key(this.source.publicKey),
        Buffer.from(envelope.signature, "base64"),
      )
    )
      throw new Error("插件目录签名校验失败 / Invalid market signature");
    const catalog = z
      .object({ format: z.literal(1), entries: z.array(entrySchema).max(200) })
      .strict()
      .parse(JSON.parse(payload.toString("utf8")));
    const ids = new Set<string>();
    return catalog.entries.map((item) => {
      const manifest = parsePluginManifest(item.manifest);
      semver.parse(manifest.version);
      if (ids.has(manifest.id)) throw new Error("Duplicate market plugin");
      ids.add(manifest.id);
      address(item.url, this.loopback);
      if (compareVersions(item.minHostVersion, item.maxHostVersion) >= 0)
        throw new Error("Invalid compatibility interval");
      return { ...item, manifest };
    });
  }
  async configure(input: PluginMarketSource) {
    return this.exclusive(async () => {
      const source = marketSourceSchema.parse(input);
      source.mode ??= "signed";
      if (source.url) {
        address(source.url, this.loopback);
        if (source.mode !== "github") this.key(source.publicKey);
      } else if (source.publicKey) throw new Error("Source URL required");
      await writeJson(join(this.root, "source.json"), source);
      this.source = source;
      this.entries = [];
      this.fetchedAt = undefined;
      this.error = undefined;
    });
  }
  async snapshot(refresh = false): Promise<PluginMarketSnapshot> {
    if (refresh && this.source.mode === "github") {
      this.githubRefresh ??= this.refreshGithub().finally(() => {
        this.githubRefresh = undefined;
      });
      await this.githubRefresh;
    }
    if (refresh && this.source.mode !== "github" && this.source.url)
      await this.exclusive(async () => {
        try {
          const envelope: unknown = JSON.parse(
            (
              await download(
                this.source.url,
                9 * 1024 * 1024,
                this.loopback,
                this.request,
              )
            ).toString("utf8"),
          );
          const entries = this.validate(envelope);
          const fetchedAt = new Date().toISOString();
          await writeJson(join(this.root, "catalog.json"), {
            source: this.source,
            envelope,
            fetchedAt,
          });
          this.entries = entries;
          this.fetchedAt = fetchedAt;
          this.error = undefined;
        } catch (cause) {
          this.error = String(cause);
        }
      });
    return {
      source: this.source,
      entries: this.entries.map((entry) => ({
        ...entry,
        compatibilityIssues: hostCompatibilityIssues(entry.manifest),
      })),
      hostVersion: this.hostVersion,
      platform: `${process.platform}-${process.arch}`,
      capabilities: HOST_CAPABILITIES,
      pendingUpdates: (await this.pendingUpdates()).map((item) => ({
        id: item.entry.manifest.id,
        version: item.entry.manifest.version,
      })),
      ...(this.fetchedAt ? { fetchedAt: this.fetchedAt } : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }
  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.pending)
      throw new HostError(
        "CONFLICT",
        "plugin-market",
        "Market operation in progress",
        true,
      );
    this.pending = true;
    try {
      return await operation();
    } finally {
      this.pending = false;
    }
  }
  async install(id: string, expected: string) {
    return this.exclusive(async () => {
      const entry = this.entries.find(
        (item) => item.manifest.id === id && item.sha256 === expected,
      );
      if (!entry)
        throw new HostError(
          "CONFLICT",
          "plugin-market",
          "Market selection changed; refresh and retry",
          true,
        );
      if (
        !compatible(
          entry,
          this.hostVersion,
          `${process.platform}-${process.arch}`,
        )
      )
        throw new HostError(
          "INVALID_STATE",
          "plugin-market",
          "Plugin is incompatible with this application version or platform",
          false,
        );
      if (entry.repository) {
        const current = await githubReleaseEntries(
          entry.repository,
          this.request,
        );
        if (
          !current.some(
            (value) =>
              value.manifest.id === id &&
              value.sha256 === expected &&
              value.tag === entry.tag,
          )
        )
          throw new Error("Release withdrawn or changed; refresh and retry");
      }
      const bytes = await this.entryBytes(entry);
      if (bytes.length !== entry.bytes || digest(bytes) !== entry.sha256)
        throw new Error("Plugin download checksum mismatch");
      await this.admit(
        bytes,
        entry.repository ? `github:${entry.repository}` : this.source.url,
        entry,
        !!entry.repository &&
          !!this.plugins
            .packageCandidates()
            .find((item) => item.manifest.id === id)?.active
          ? "manual"
          : false,
      );
    });
  }
  async importFile(path: string) {
    return this.exclusive(async () => {
      if ((await stat(path)).size > PACKAGE_LIMIT)
        throw new HostError(
          "INVALID_STATE",
          "plugin-market",
          "Plugin package exceeds 64 MiB",
          false,
        );
      await this.admit(await readFile(path), "local");
    });
  }
  private async admit(
    bytes: Buffer,
    source: string,
    entry?: PluginMarketEntry,
    stage: false | "manual" | "automatic" = false,
  ) {
    const value = decodePackage(bytes);
    this.id(value.manifest.id);
    const issues = hostCompatibilityIssues(value.manifest);
    if (issues.length) throw new Error(issues.join("; "));
    if (
      !compatible(
        value.compatibility as PluginMarketEntry,
        this.hostVersion,
        `${process.platform}-${process.arch}`,
      )
    )
      throw new HostError(
        "INVALID_STATE",
        "plugin-market",
        "Plugin package is incompatible with this application",
        false,
      );
    if (
      entry &&
      JSON.stringify(value.compatibility) !==
        JSON.stringify({
          minHostVersion: entry.minHostVersion,
          maxHostVersion: entry.maxHostVersion,
          platforms: entry.platforms,
        })
    )
      throw new Error("Package compatibility does not match signed catalog");
    if (
      entry &&
      JSON.stringify(value.manifest) !== JSON.stringify(entry.manifest)
    )
      throw new Error("Package manifest does not match signed catalog");
    const sha = digest(bytes);
    const folder = join(this.root, "packages", value.manifest.id, sha);
    const staging = join(this.root, "staging", randomUUID());
    await mkdir(staging, { recursive: true });
    try {
      for (const [path, content] of Object.entries(value.files)) {
        await mkdir(dirname(join(staging, path)), { recursive: true });
        await writeFile(join(staging, path), content, { flag: "wx" });
      }
      await mkdir(dirname(folder), { recursive: true });
      try {
        await rename(staging, folder);
      } catch (cause) {
        const existing = await lstat(folder).catch(() => undefined);
        if (
          !["EEXIST", "ENOTEMPTY", "EPERM"].includes(
            (cause as NodeJS.ErrnoException).code ?? "",
          ) ||
          !existing?.isDirectory() ||
          existing.isSymbolicLink()
        )
          throw cause;
        // Existing content is verified against treeDigest by installPackage below.
      }
      const record = {
        digest: sha,
        version: value.manifest.version,
        installedAt: new Date().toISOString(),
        source,
        ...(entry?.repository ? { repository: entry.repository } : {}),
        treeDigest: value.treeDigest,
      };
      if (stage && entry) {
        const queue = await this.pendingUpdates();
        await writeJson(join(this.root, "pending.json"), [
          ...queue.filter(
            (item) => item.entry.manifest.id !== entry.manifest.id,
          ),
          { entry, folder, record, automatic: stage === "automatic" },
        ]);
      } else await this.plugins.installPackage(folder, record);
      const records = await this.versions(value.manifest.id);
      await writeJson(
        join(this.root, "history", `${value.manifest.id}.json`),
        [
          { ...record, compatibility: value.compatibility },
          ...records.filter((item) => item.digest !== sha),
        ].slice(0, 20),
      );
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  versions(id: string): Promise<PluginPackageRecord[]> {
    this.id(id);
    return readJson(join(this.root, "history", `${id}.json`), []);
  }
  async rollback(id: string, sha: string) {
    this.id(id);
    hash.parse(sha);
    return this.exclusive(async () => {
      const record = (await this.versions(id)).find(
        (item) => item.digest === sha,
      ) as
        | (PluginPackageRecord & {
            treeDigest: string;
            compatibility?: Pick<
              PluginMarketEntry,
              "minHostVersion" | "maxHostVersion" | "platforms"
            >;
          })
        | undefined;
      if (!record)
        throw new HostError(
          "NOT_FOUND",
          "plugin-market",
          "Installed version unavailable",
          false,
        );
      if (
        record.compatibility &&
        !compatible(
          record.compatibility as PluginMarketEntry,
          this.hostVersion,
          `${process.platform}-${process.arch}`,
        )
      )
        throw new HostError(
          "INVALID_STATE",
          "plugin-market",
          "Previous version incompatible",
          false,
        );
      await this.plugins.installPackage(
        join(this.root, "packages", id, sha),
        record,
      );
    });
  }
  private timer: ReturnType<typeof setInterval> | undefined;
  async addRepository(input: string) {
    const repository = repositoryName(input);
    const entries = await githubReleaseEntries(repository, this.request);
    await this.configure({
      url: "https://api.github.com/search/repositories?q=topic%3Amodera-plugin",
      publicKey: "",
      mode: "github",
      autoUpdate: this.source.autoUpdate ?? true,
      repositories: [
        ...new Set([...(this.source.repositories ?? []), repository]),
      ],
    });
    this.entries = entries;
    await this.snapshot(true);
  }
  private async refreshGithub() {
    return this.exclusive(async () => {
      const repositories = new Set(this.source.repositories ?? []);
      const errors: string[] = [];
      try {
        for (const repo of await discoverGithubPlugins(this.request))
          repositories.add(repo);
      } catch (cause) {
        errors.push(String(cause));
      }
      const entries: PluginMarketEntry[] = [];
      const list = [...repositories].slice(0, 100);
      // Bound network concurrency and keep one unavailable author from hiding the rest.
      let offset = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, list.length) }, async () => {
          while (offset < list.length) {
            const repo = list[offset++]!;
            try {
              entries.push(...(await githubReleaseEntries(repo, this.request)));
            } catch (cause) {
              errors.push(`${repo}: ${String(cause)}`);
            }
          }
        }),
      );
      const ids = new Set<string>();
      this.entries = entries.filter((entry) => {
        if (ids.has(entry.manifest.id)) {
          errors.push(`Duplicate identity: ${entry.manifest.id}`);
          return false;
        }
        ids.add(entry.manifest.id);
        return true;
      });
      this.fetchedAt = new Date().toISOString();
      this.error = errors.length ? errors.join("\n") : undefined;
      // Unverified caches are never used as an installation authority.
    });
  }
  private async entryBytes(entry: PluginMarketEntry) {
    const bytes =
      entry.repository && entry.assetApiUrl
        ? await githubDownload(
            entry.assetApiUrl,
            entry.bytes,
            this.request,
            true,
          )
        : await download(entry.url, entry.bytes, this.loopback, this.request);
    if (bytes.length !== entry.bytes || digest(bytes) !== entry.sha256)
      throw new Error("Plugin download checksum mismatch");
    return bytes;
  }
  private pendingUpdates(): Promise<
    {
      entry: PluginMarketEntry;
      folder: string;
      record: PluginPackageRecord & { treeDigest: string };
      automatic?: boolean;
    }[]
  > {
    return readJson(join(this.root, "pending.json"), []);
  }
  async checkUpdates() {
    await this.snapshot(true);
    if (!this.source.autoUpdate) return;
    for (const current of this.plugins.packageCandidates()) {
      const entry = this.entries.find(
        (value) => value.manifest.id === current.manifest.id,
      );
      if (
        !entry ||
        compareVersions(entry.manifest.version, current.manifest.version) <=
          0 ||
        !compatible(
          entry,
          this.hostVersion,
          `${process.platform}-${process.arch}`,
        ) ||
        hostCompatibilityIssues(entry.manifest).length ||
        !samePluginApproval(entry.manifest, current.manifest)
      )
        continue;
      const expected =
        current.repository ??
        (current.bundled
          ? `modera-ai/plugin-${current.manifest.id.replace(/^modera\./, "")}`
          : undefined);
      if (!entry.repository || entry.repository !== expected) continue;
      if (
        (await this.pendingUpdates()).some(
          (item) =>
            item.entry.manifest.id === entry.manifest.id &&
            item.entry.sha256 === entry.sha256,
        )
      )
        continue;
      try {
        await this.exclusive(async () =>
          this.admit(
            await this.entryBytes(entry),
            `github:${entry.repository}`,
            entry,
            "automatic",
          ),
        );
      } catch (cause) {
        this.error = `${entry.manifest.id}: ${String(cause)}`;
      }
    }
  }
  async applyPending() {
    const failed: Awaited<ReturnType<PluginMarket["pendingUpdates"]>> = [];
    for (const item of await this.pendingUpdates()) {
      if (!this.source.autoUpdate && item.automatic !== false) {
        failed.push(item);
        continue;
      }
      try {
        const current = this.plugins
          .packageCandidates()
          .find((value) => value.manifest.id === item.entry.manifest.id);
        if (
          !current ||
          compareVersions(
            item.entry.manifest.version,
            current.manifest.version,
          ) <= 0
        )
          continue;
        const expected =
          current.repository ??
          (current.bundled
            ? `modera-ai/plugin-${current.manifest.id.replace(/^modera\./, "")}`
            : undefined);
        if (
          !expected ||
          item.entry.repository !== expected ||
          (item.automatic !== false &&
            !samePluginApproval(current.manifest, item.entry.manifest)) ||
          !compatible(
            item.entry,
            this.hostVersion,
            `${process.platform}-${process.arch}`,
          ) ||
          hostCompatibilityIssues(item.entry.manifest).length
        )
          throw new Error("Pending update no longer compatible or approved");
        // The extracted tree is verified by the installer again before any code loads.
        await this.plugins.installPackage(item.folder, item.record);
      } catch (cause) {
        failed.push(item);
        this.error = `Pending update retained: ${String(cause)}`;
      }
    }
    await writeJson(join(this.root, "pending.json"), failed);
  }
  start() {
    this.stop();
    void this.checkUpdates().catch((cause) => {
      this.error = String(cause);
    });
    this.timer = setInterval(
      () => {
        void this.checkUpdates().catch((cause) => {
          this.error = String(cause);
        });
      },
      6 * 60 * 60 * 1000,
    );
    this.timer.unref();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
  private id(id: string) {
    z.string()
      .regex(/^[a-z][a-z0-9.-]+$/)
      .max(120)
      .refine((value) => !value.includes("..") && !value.endsWith("."))
      .parse(id);
  }
}
