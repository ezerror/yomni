import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  mkdir,
  readdir,
  mkdtemp,
  readFile,
  writeFile,
  realpath,
  lstat,
  rm,
} from "node:fs/promises";
import { join, relative, isAbsolute, resolve } from "node:path";
import { z } from "zod";
import type {
  PluginMarketEntry,
  PluginMarketSource,
  PluginMarketSnapshot,
  PluginPackageRecord,
  PluginInstallPlan,
  PluginManifest,
  PluginInstallProgress,
} from "@yomni/contracts";
import {
  HOST_CAPABILITIES,
  hostCompatibilityIssues,
  samePluginApproval,
} from "@yomni/contracts";
import { parsePluginManifest } from "@yomni/plugin-host";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { HostError } from "../infrastructure/host-error";
import type { PluginService } from "./plugin-service";
import { resolveInstallPlan } from "./plugin-install-plan";
import {
  NpmPluginCatalog,
  marketSourceSchema,
  npmPluginSelector,
} from "./packages/npm-catalog";
import { PluginInstallationService } from "./packages/plugin-installation-service";
import {
  importOfflineInstallation,
  readPluginInstallation,
} from "./packages/offline-installation";
import {
  extractRegularArchive,
  inspectNpmTarball,
} from "./packages/npm-tarball";
import { packageDigest } from "./packages/package-digest";
import { prepareRevisionPackage } from "./packages/revision-package";
import { pruneInstallationCache } from "./packages/installation-cache";
import { inspectBundleMembers } from "./packages/bundle-members";
import { inspectPluginPackage } from "./packages/inspect-package";
import {
  GithubPluginCatalog,
  githubRepository,
} from "./packages/github-catalog";
export { marketSourceSchema };
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const idSchema = z
  .string()
  .regex(/^[a-z][a-z0-9.-]+$/)
  .refine((value) => !value.includes("..") && !value.endsWith("."));
const semver = z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/);
const manifestSchema = z
  .unknown()
  .transform((value) => parsePluginManifest(value));
const recordSchema = z
  .object({
    digest: hash,
    archiveSha256: hash,
    version: semver,
    installedAt: z.string().datetime(),
    source: z.enum(["npm", "github", "local"]),
    packageName: z.string().min(1).max(214),
    registry: z.string().url().optional(),
    repository: z.string().optional(),
    bundleId: idSchema.optional(),
  })
  .strict();
const entrySchema = z
  .object({
    packageName: z.string().min(1).max(214),
    registry: z.string().url(),
    integrity: z.string().startsWith("sha512-"),
    manifest: manifestSchema,
    url: z.string().url(),
    sha256: hash,
    bytes: z.number().int().nonnegative(),
    minHostVersion: semver,
    platforms: z.array(z.string()),
    notes: z.string(),
    compatibilityIssues: z.array(z.string()).optional(),
    github: z
      .object({ repository: z.string(), tag: z.string(), asset: z.string() })
      .strict()
      .optional(),
  })
  .strict();
const preparedSchema = z
  .object({
    folder: z.string(),
    record: recordSchema,
    manifest: manifestSchema,
  })
  .strict();
const pendingSchema = z
  .object({
    format: z.literal(1),
    batches: z.array(
      z
        .object({
          id: z.string().uuid(),
          root: entrySchema,
          entries: z.array(entrySchema),
          prepared: z.array(preparedSchema),
          approvals: z.array(manifestSchema),
          baseline: z.string(),
          ids: z.array(idSchema),
          automatic: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
type Prepared = z.infer<typeof preparedSchema>;
type Pending = z.infer<typeof pendingSchema>["batches"][number];
export function compareVersions(a: string, b: string) {
  const left = semver.parse(a).split(/[.+-]/).slice(0, 3).map(Number),
    right = semver.parse(b).split(/[.+-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i++)
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  const pre = (value: string) =>
    value.split("+")[0]!.split("-").slice(1).join("-");
  const l = pre(a),
    r = pre(b);
  if (!l || !r) return l ? -1 : r ? 1 : 0;
  const lp = l.split("."),
    rp = r.split(".");
  for (let i = 0; i < Math.max(lp.length, rp.length); i++) {
    const x = lp[i],
      y = rp[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x),
      yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) - Number(y);
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
export function compatible(
  entry: PluginMarketEntry,
  host: string,
  platform: string,
) {
  return (
    compareVersions(host, entry.minHostVersion) >= 0 &&
    !hostCompatibilityIssues(entry.manifest).length &&
    (entry.platforms.includes("any") || entry.platforms.includes(platform))
  );
}

/** Coordinates reviewed installations. Dependencies and plugin code stay in their own tree. */
export class PluginMarket {
  prepareRevision(directory: string, digest: string, signal?: AbortSignal) {
    const combined = AbortSignal.any([
      this.signal(),
      ...(signal ? [signal] : []),
    ]);
    return this.exclusive(async () => {
      combined.throwIfAborted();
      const prepared = await prepareRevisionPackage({
        directory,
        digest,
        root: join(this.root, "installations"),
        registry: this.source.registry,
        signal: combined,
      });
      // Preview/install callers own this preparation for the process lifetime.
      this.revisionLeases.add(prepared);
      return prepared;
    });
  }
  private readonly revisionLeases = new Set<string>();
  private cacheTimer: ReturnType<typeof setTimeout> | undefined;
  private source: PluginMarketSource = {
    registry: "https://registry.npmjs.org/",
    packages: [],
    autoUpdate: false,
  };
  private entries: PluginMarketEntry[] = [];
  private fetchedAt: string | undefined;
  private error: string | undefined;
  private sourceConfigurationInvalid = false;
  private tail: Promise<unknown> = Promise.resolve();
  private refreshing: Promise<void> | undefined;
  private readonly catalog: NpmPluginCatalog;
  private readonly githubCatalog: GithubPluginCatalog;
  private readonly installations = new Map<string, PluginInstallProgress>();
  private packagePreparationState:
    | {
        controller: AbortController;
        phase: "checking" | "preparing" | "cancelling";
        packageName: string | undefined;
      }
    | undefined;
  private lifetime = new AbortController();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly plans = new Map<
    string,
    {
      plan: PluginInstallPlan;
      fingerprint: string;
      source: string;
      expires: number;
      account: AbortSignal;
      prepared: Map<string, Prepared>;
      builds: Map<string, string[]>;
    }
  >();
  constructor(
    private readonly root: string,
    private readonly plugins: PluginService,
    readonly hostVersion: string,
    private readonly options: {
      defaults?: string;
      request?: typeof fetch;
      refreshCooldownMs?: number;
    } = {},
  ) {
    this.catalog = new NpmPluginCatalog(root, options.request);
    this.githubCatalog = new GithubPluginCatalog(root, options.request);
  }
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation, operation);
    this.tail = next.catch(() => {});
    return next;
  }
  private signal() {
    return AbortSignal.any([
      this.lifetime.signal,
      this.plugins.publicCapabilities.accountSignal,
    ]);
  }
  private baseline(ids?: ReadonlySet<string>) {
    return JSON.stringify(
      this.plugins
        .packageCandidates()
        .filter((item) => !ids || ids.has(item.manifest.id))
        .map(({ active: _active, ...item }) => item)
        .sort((a, b) => a.manifest.id.localeCompare(b.manifest.id)),
    );
  }
  private fingerprint() {
    return JSON.stringify(this.plugins.packageCandidates());
  }
  private failure(
    cause: unknown,
    message = "插件安装失败 / Plugin installation failed",
  ) {
    if (cause instanceof HostError) return cause;
    console.error("[PluginMarket]", cause);
    return new HostError("INVALID_STATE", "plugin-install", message, false);
  }
  async initialize() {
    try {
      const fallback = this.options.defaults
        ? await readJson(this.options.defaults, this.source)
        : this.source;
      const stored = await readJson(join(this.root, "source.json"), fallback);
      this.source = marketSourceSchema.parse({
        ...stored,
        repositories: stored.repositories ?? fallback.repositories,
      });
    } catch (cause) {
      this.sourceConfigurationInvalid = true;
      this.error =
        "插件来源配置无效，请重新设置 / Invalid plugin source settings";
      console.error("[PluginMarket settings]", cause);
    }
  }
  private async setSource(source: PluginMarketSource) {
    this.source = marketSourceSchema.parse(source);
    this.sourceConfigurationInvalid = false;
    await writeJson(join(this.root, "source.json"), this.source);
    this.plans.clear();
    this.entries = [];
    this.fetchedAt = undefined;
    this.error = undefined;
  }
  configure(source: PluginMarketSource) {
    return this.exclusive(() => this.setSource(source));
  }
  installationProgress() {
    return [...this.installations.values()].map((value) => ({ ...value }));
  }
  packagePreparation() {
    const state = this.packagePreparationState;
    return state
      ? {
          phase: state.phase,
          ...(state.packageName ? { packageName: state.packageName } : {}),
        }
      : null;
  }
  cancelPackagePreparation() {
    const state = this.packagePreparationState;
    if (!state) return;
    state.phase = "cancelling";
    state.controller.abort();
  }
  async snapshot(refresh = false): Promise<PluginMarketSnapshot> {
    if (
      !this.sourceConfigurationInvalid &&
      (refresh || !this.fetchedAt) &&
      (!this.fetchedAt ||
        Date.now() - Date.parse(this.fetchedAt) >=
          (this.options.refreshCooldownMs ?? 0))
    ) {
      this.refreshing ??= this.refreshCatalog().finally(() => {
        this.refreshing = undefined;
      });
      await this.refreshing;
    }
    const pending = await this.pending().catch((cause) => {
      this.error = "待安装记录无效 / Invalid pending installation record";
      console.error(cause);
      return [];
    });
    return {
      source: structuredClone(this.source),
      entries: structuredClone(this.entries),
      installations: this.installationProgress(),
      hostVersion: this.hostVersion,
      platform: `${process.platform}-${process.arch}`,
      capabilities: HOST_CAPABILITIES,
      pendingUpdates: pending.flatMap((batch) =>
        batch.prepared.map((item) => ({
          id: item.manifest.id,
          version: item.manifest.version,
        })),
      ),
      ...(this.fetchedAt ? { fetchedAt: this.fetchedAt } : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }
  addPackage(selector: string) {
    return this.exclusive(async () => {
      if (
        /^(?:github:|https:\/\/github\.com\/|[A-Za-z0-9-]+\/)/i.test(
          selector.trim(),
        )
      ) {
        const repository = githubRepository(selector);
        const entry = await this.githubCatalog.resolve(
          repository,
          this.source.registry,
          this.signal(),
        );
        const entries = this.entries.filter(
          (item) => item.manifest.id !== entry.manifest.id,
        );
        await this.setSource({
          ...this.source,
          repositories: [
            ...new Set([...(this.source.repositories ?? []), repository]),
          ],
        });
        this.entries = [...entries, entry];
        this.fetchedAt = new Date().toISOString();
        return;
      }
      const selected = npmPluginSelector(selector);
      const entry = await this.catalog.resolve(
        selector,
        this.source,
        this.signal(),
      );
      const entries = this.entries.filter(
        (item) => item.manifest.id !== entry.manifest.id,
      );
      await this.setSource({
        ...this.source,
        packages: [
          ...this.source.packages.filter(
            (value) => npmPluginSelector(value).name !== selected.name,
          ),
          selector.trim(),
        ],
      });
      this.entries = [...entries, entry];
      this.fetchedAt = new Date().toISOString();
    });
  }
  private refreshCatalog() {
    return this.exclusive(() => this.refreshCatalogEntries());
  }
  private async refreshCatalogEntries() {
    const selectors = [
      ...new Set([
        ...this.source.packages,
        ...this.plugins
          .packageCandidates()
          .filter(
            (item) =>
              item.source === "npm" &&
              item.registry === this.source.registry &&
              item.packageName,
          )
          .map((item) => item.packageName!),
      ]),
    ];
    const repositories = [
      ...new Set([
        ...(this.source.repositories ?? []),
        ...this.plugins
          .packageCandidates()
          .flatMap((item) =>
            item.source === "github" && item.repository
              ? [item.repository]
              : [],
          ),
      ]),
    ];
    const signal = this.signal();
    const sources = [
      ...repositories.map(
        (repository) => () =>
          this.githubCatalog.resolve(repository, this.source.registry, signal),
      ),
      ...selectors.map(
        (selector) => () => this.catalog.resolve(selector, this.source, signal),
      ),
    ];
    const entries: PluginMarketEntry[] = [],
      failures: string[] = [];
    let offset = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, sources.length) }, async () => {
        while (offset < sources.length) {
          const index = offset++;
          try {
            entries.push(await sources[index]!());
          } catch (cause) {
            console.warn("[Plugin market source]", cause);
            failures.push(String(index));
          }
        }
      }),
    );
    signal.throwIfAborted();
    const ids = new Set<string>();
    this.entries = entries.filter((entry) => {
      if (ids.has(entry.manifest.id)) {
        failures.push(entry.packageName);
        return false;
      }
      ids.add(entry.manifest.id);
      return true;
    });
    this.fetchedAt = new Date().toISOString();
    this.error = failures.length
      ? "部分插件来源暂不可用，请刷新重试；已安装插件仍可使用 / Some plugin sources are unavailable; refresh to retry. Installed plugins remain available"
      : undefined;
  }
  async planInstall(id: string, expected: string): Promise<PluginInstallPlan> {
    idSchema.parse(id);
    hash.parse(expected);
    return this.exclusive(async () => {
      const root = this.entries.find(
        (item) => item.manifest.id === id && item.sha256 === expected,
      );
      if (!root)
        throw new Error("Plugin selection changed; refresh and review again");
      return this.createPlan(root);
    });
  }
  private async createPlan(
    root: PluginMarketEntry,
    signal = this.signal(),
    preparedRoot?: Prepared,
  ): Promise<PluginInstallPlan> {
    const prepared = new Map<string, Prepared>();
    const builds = new Map<string, string[]>();
    const embeddedEntries: PluginMarketEntry[] = [];
    if (root.manifest.bundle) {
      const blocked: string[] = [];
      const parent =
        preparedRoot ?? (await this.prepare(root, signal, [], blocked));
      prepared.set(root.manifest.id, parent);
      if (blocked.length) builds.set(root.manifest.id, blocked);
      const members = await inspectBundleMembers(
        parent.folder,
        join(this.root, "installations", parent.record.digest),
        parent.manifest,
      );
      for (const member of members) {
        const current = this.plugins
          .packageCandidates()
          .find((item) => item.manifest.id === member.manifest.id);
        if (
          current?.manifest.version === member.manifest.version &&
          current.bundleId !== root.manifest.id
        )
          continue;
        prepared.set(member.manifest.id, {
          folder: member.folder,
          manifest: member.manifest,
          record: {
            ...parent.record,
            packageName: member.packageName,
            version: member.manifest.version,
            bundleId: root.manifest.id,
          },
        });
        embeddedEntries.push({
          ...root,
          packageName: member.packageName,
          manifest: member.manifest,
          url: "yomni-bundle:" + root.manifest.id,
          bytes: 0,
        });
      }
    }
    const account = this.plugins.publicCapabilities.accountSignal,
      entries = [
        root,
        ...embeddedEntries,
        ...this.entries.filter(
          (item) =>
            item.manifest.id !== root.manifest.id &&
            !embeddedEntries.some(
              (entry) => entry.manifest.id === item.manifest.id,
            ),
        ),
      ],
      visiting = new Set<string>();
    const discover = async (manifest: PluginManifest) => {
      if (visiting.has(manifest.id)) return;
      visiting.add(manifest.id);
      for (const dependency of [
        ...(manifest.dependencies ?? []),
        ...(manifest.bundle?.members ?? []),
      ]) {
        if ("optional" in dependency && dependency.optional) continue;
        const installed = this.plugins
          .packageCandidates()
          .find(
            (item) =>
              item.manifest.id === dependency.id &&
              item.manifest.version === dependency.version,
          );
        if (installed) continue;
        let candidate = entries.find(
          (item) =>
            item.manifest.id === dependency.id &&
            item.manifest.version === dependency.version,
        );
        if (!candidate) {
          const publisher = entries.find(
            (item) => item.manifest.id === dependency.id,
          );
          if (!publisher)
            throw new Error(
              "缺少依赖插件，请先添加其 npm 包 / Add the required dependency's npm package",
            );
          candidate = await this.catalog.resolve(
            `${publisher.packageName}@${dependency.version}`,
            { ...this.source, registry: publisher.registry },
            signal,
          );
          if (candidate.manifest.id !== dependency.id)
            throw new Error("Dependency identity changed");
          entries.push(candidate);
        }
        await discover(candidate.manifest);
      }
    };
    await discover(root.manifest);
    signal.throwIfAborted();
    const installed = this.plugins.packageCandidates();
    const items = resolveInstallPlan(
      root,
      entries,
      installed,
      (value) =>
        compatible(
          value,
          this.hostVersion,
          `${process.platform}-${process.arch}`,
        ),
      this.plugins.installationBindings(),
    );
    for (const item of items.filter((item) => item.action !== "reuse")) {
      if (prepared.has(item.manifest.id)) continue;
      const blocked: string[] = [];
      prepared.set(
        item.manifest.id,
        await this.prepare(item.entry!, signal, [], blocked),
      );
      if (blocked.length) builds.set(item.manifest.id, blocked);
    }
    signal.throwIfAborted();
    const plan = {
      ...(builds.size
        ? {
            dependencyBuilds: [...builds].map(([pluginId, packages]) => ({
              pluginId,
              packages,
            })),
          }
        : {}),
      token: randomUUID(),
      rootId: root.manifest.id,
      items,
      restartRequired: false,
    };
    for (const [token, item] of this.plans)
      if (item.expires < Date.now() || item.account.aborted)
        this.plans.delete(token);
    this.plans.set(plan.token, {
      plan: structuredClone(plan),
      fingerprint: this.fingerprint(),
      source: JSON.stringify(this.source),
      expires: Date.now() + 600_000,
      account,
      prepared,
      builds,
    });
    return plan;
  }
  private async prepare(
    entry: PluginMarketEntry,
    signal: AbortSignal,
    approvedBuilds: readonly string[] = [],
    pendingBuilds?: string[],
  ): Promise<Prepared> {
    const progress = this.installations.get(entry.manifest.id);
    if (progress) progress.phase = "installing";
    const archive = entry.github
        ? await this.githubCatalog.archive(entry, signal)
        : await this.catalog.archive(entry.sha256),
      installer = new PluginInstallationService(
        join(this.root, "installations"),
        entry.registry,
      );
    const installation = await installer.installTarball(
      archive,
      entry.sha256,
      signal,
      undefined,
      {
        name: entry.packageName,
        version: entry.manifest.version,
        yomni: { id: entry.manifest.id },
      },
      approvedBuilds,
    );
    if (!installation.ready && pendingBuilds)
      pendingBuilds.push(...installation.receipt.blockedScripts);
    if (!installation.ready && !pendingBuilds)
      throw new Error(
        `Dependency install hooks require a publisher-prepared offline package: ${installation.receipt.blockedScripts.join(", ")}`,
      );
    const verified = await readPluginInstallation(
      installation.directory,
      installation.generation,
    );
    if (!isDeepStrictEqual(verified.manifest, entry.manifest))
      throw new Error("Prepared declaration differs from reviewed package");
    signal.throwIfAborted();
    return {
      folder: await realpath(
        join(installation.directory, "node_modules", entry.packageName),
      ),
      manifest: verified.manifest,
      record: {
        digest: installation.generation,
        archiveSha256: installation.receipt.npmSha256,
        version: installation.receipt.version,
        installedAt: new Date().toISOString(),
        source: entry.github
          ? "github"
          : entry.url.startsWith("yomni-local:")
            ? "local"
            : "npm",
        packageName: entry.packageName,
        registry: entry.registry,
        ...(entry.github ? { repository: entry.github.repository } : {}),
      },
    };
  }
  confirmInstall(token: string, grantReviewed = true) {
    return this.exclusive(async () => {
      const saved = this.plans.get(token);
      this.plans.delete(token);
      if (
        !saved ||
        saved.expires < Date.now() ||
        saved.account.aborted ||
        saved.account !== this.plugins.publicCapabilities.accountSignal ||
        saved.fingerprint !== this.fingerprint() ||
        saved.source !== JSON.stringify(this.source)
      )
        throw new Error("Install plan expired; review again");
      const pending = await this.pending(),
        ids = new Set(saved.plan.items.map((item) => item.manifest.id));
      if (
        pending.some((batch) =>
          batch.prepared.some((item) => ids.has(item.manifest.id)),
        )
      )
        throw new Error(
          "An installation is already pending; cancel it or restart first",
        );
      const signal = this.signal(),
        prepared: Prepared[] = [];
      this.installations.clear();
      try {
        const bundleRoot = saved.plan.items.find(
          (item) => item.manifest.id === saved.plan.rootId,
        );
        const rootBuilds = saved.builds.get(saved.plan.rootId);
        if (bundleRoot?.manifest.bundle && rootBuilds?.length) {
          const ready = await this.prepare(
            bundleRoot.entry!,
            signal,
            rootBuilds,
          );
          saved.prepared.set(saved.plan.rootId, ready);
          saved.builds.delete(saved.plan.rootId);
          for (const member of await inspectBundleMembers(
            ready.folder,
            join(this.root, "installations", ready.record.digest),
            ready.manifest,
          )) {
            if (!saved.prepared.has(member.manifest.id)) continue;
            saved.prepared.set(member.manifest.id, {
              folder: member.folder,
              manifest: member.manifest,
              record: {
                ...ready.record,
                packageName: member.packageName,
                version: member.manifest.version,
                bundleId: ready.manifest.id,
              },
            });
          }
        }
        for (const item of saved.plan.items.filter(
          (item) => item.action !== "reuse",
        )) {
          this.installations.set(item.manifest.id, {
            id: item.manifest.id,
            rootId: saved.plan.rootId,
            phase: "verifying",
            received: item.entry!.bytes,
            total: item.entry!.bytes,
          });
          const builds = saved.builds.get(item.manifest.id);
          if (builds?.length) {
            prepared.push(await this.prepare(item.entry!, signal, builds));
          } else {
            const ready = saved.prepared.get(item.manifest.id);
            if (!ready) throw new Error("Reviewed preparation is missing");
            const verified = await readPluginInstallation(
              join(this.root, "installations", ready.record.digest),
              ready.record.digest,
            );
            if (
              !verified.ready ||
              !isDeepStrictEqual(
                (await inspectPluginPackage(ready.folder)).manifest,
                item.manifest,
              )
            )
              throw new Error("Reviewed preparation changed");
            prepared.push(ready);
          }
        }
        if (
          saved.fingerprint !== this.fingerprint() ||
          saved.source !== JSON.stringify(this.source)
        )
          throw new Error("Installation state changed during preparation");
        signal.throwIfAborted();
        const root = saved.plan.items.find(
            (item) => item.manifest.id === saved.plan.rootId,
          )!.entry!,
          entries = saved.plan.items.flatMap((item) =>
            item.entry ? [item.entry] : [],
          ),
          approvals = grantReviewed
            ? saved.plan.items
                .filter((item) => item.reviewRequired)
                .map((item) => item.manifest)
            : [];
        resolveInstallPlan(
          root,
          entries,
          this.plugins.packageCandidates(),
          (value) =>
            compatible(
              value,
              this.hostVersion,
              `${process.platform}-${process.arch}`,
            ),
          this.plugins.installationBindings(),
        );
        await this.plugins.installPackages(
          prepared,
          approvals,
          saved.fingerprint,
          signal,
        );
        for (const item of prepared)
          await this.history(item).catch((cause) =>
            console.warn("[Plugin history]", cause),
          );
        for (const progress of this.installations.values())
          progress.phase = "completed";
        await this.pruneCacheNow().catch((cause) =>
          console.warn("[Plugin cache]", cause),
        );
      } catch (cause) {
        for (const progress of this.installations.values()) {
          progress.phase = "failed";
          progress.error = "插件安装失败 / Plugin installation failed";
        }
        throw this.failure(cause);
      }
    });
  }
  discardInstallPlan(token: string) {
    this.plans.delete(z.string().uuid().parse(token));
    return this.exclusive(() =>
      this.pruneCacheNow().catch((cause) =>
        console.warn("[Plugin cache]", cause),
      ),
    );
  }
  private async history(item: Prepared) {
    const records = await this.versions(item.manifest.id);
    await writeJson(join(this.root, "history", item.manifest.id + ".json"), [
      item.record,
      ...records.filter((record) => record.digest !== item.record.digest),
    ]);
  }
  async versions(id: string): Promise<PluginPackageRecord[]> {
    idSchema.parse(id);
    return z
      .array(recordSchema)
      .parse(await readJson(join(this.root, "history", id + ".json"), []));
  }
  rollback(id: string, generation: string) {
    idSchema.parse(id);
    hash.parse(generation);
    return this.exclusive(async () => {
      const record = (await this.versions(id)).find(
        (item) => item.digest === generation,
      );
      if (!record) throw new Error("Installed version unavailable");
      const verified = await readPluginInstallation(
        join(this.root, "installations", generation),
        generation,
      );
      const rootFolder = await realpath(
        join(verified.directory, "node_modules", verified.receipt.packageName),
      );
      const member = record.bundleId
        ? (
            await inspectBundleMembers(
              rootFolder,
              verified.directory,
              verified.manifest,
            )
          ).find(
            (item) =>
              item.manifest.id === id &&
              item.packageName === record.packageName,
          )
        : undefined;
      const manifest = member?.manifest ?? verified.manifest;
      const folder = member?.folder ?? rootFolder;
      if (
        manifest.id !== id ||
        manifest.version !== record.version ||
        !verified.ready ||
        hostCompatibilityIssues(manifest).length
      )
        throw new Error("Previous version is not usable");
      if (manifest.bundle) {
        const plan = await this.createPlan(
          {
            packageName: record.packageName,
            registry: record.registry ?? this.source.registry,
            integrity: "sha512-cached",
            manifest,
            url: "yomni-local:" + record.archiveSha256,
            sha256: record.archiveSha256,
            bytes: 0,
            minHostVersion: "0.0.0",
            platforms: ["any"],
            notes: "",
          },
          this.signal(),
          { folder, manifest, record },
        );
        return plan.token;
      }
      await this.plugins.installPackage(folder, record);
    }).then((token) => (token ? this.confirmInstall(token, false) : undefined));
  }
  async importFile(file: string) {
    if (this.packagePreparationState)
      throw new Error("Plugin package preparation already in progress");
    const preparation = {
      controller: new AbortController(),
      phase: "checking" as "checking" | "preparing" | "cancelling",
      packageName: undefined as string | undefined,
    };
    this.packagePreparationState = preparation;
    try {
      return await this.exclusive(async () => {
        const signal = AbortSignal.any([
            this.signal(),
            preparation.controller.signal,
          ]),
          account = this.plugins.publicCapabilities.accountSignal,
          metadata = await lstat(file);
        signal.throwIfAborted();
        if (!metadata.isFile() || metadata.isSymbolicLink())
          throw new Error("Invalid plugin archive");
        await mkdir(this.root, { recursive: true });
        const staging = await mkdtemp(join(resolve(this.root), ".import-"));
        try {
          let installation: Awaited<ReturnType<typeof readPluginInstallation>>;
          if (file.endsWith(".yomni.tgz")) {
            const sha256 = packageDigest(await readFile(file)),
              inspection = join(staging, "offline");
            await extractRegularArchive(file, inspection);
            const receipt = await readFile(join(inspection, "receipt.json"));
            const generation = packageDigest(receipt),
              directory = join(this.root, "installations", generation);
            const exists = await lstat(directory).catch((error) => {
              if (error.code !== "ENOENT") throw error;
            });
            installation = exists
              ? await readPluginInstallation(directory, generation)
              : await importOfflineInstallation(
                  file,
                  { sha256, generation },
                  join(this.root, "installations"),
                );
          } else {
            const bytes = await readFile(file),
              digest = packageDigest(bytes);
            const inspected = await inspectNpmTarball(
              file,
              digest,
              join(staging, "package"),
            );
            signal.throwIfAborted();
            preparation.packageName = inspected.package.name;
            preparation.phase = "preparing";
            const downloads = join(this.root, "downloads");
            await mkdir(downloads, { recursive: true });
            const cached = join(downloads, digest + ".tgz");
            try {
              await writeFile(cached, bytes, { flag: "wx" });
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "EEXIST")
                throw error;
            }
            // The normal catalog archive boundary verifies the cached bytes again.
            await this.catalog.archive(digest);
            return await this.createPlan(
              {
                packageName: inspected.package.name,
                registry: this.source.registry,
                integrity:
                  "sha512-" +
                  createHash("sha512").update(bytes).digest("base64"),
                manifest: inspected.manifest,
                url: "yomni-local:" + digest,
                sha256: digest,
                bytes: bytes.length,
                minHostVersion: "0.0.0",
                platforms: ["any"],
                notes: "",
              },
              signal,
            );
          }
          if (
            !installation.ready ||
            hostCompatibilityIssues(installation.manifest).length
          )
            throw new Error(
              "Plugin requires a compatible publisher-prepared package",
            );
          signal.throwIfAborted();
          if (account !== this.plugins.publicCapabilities.accountSignal)
            throw new Error("Installation account changed");
          const item: Prepared = {
            folder: await realpath(
              join(
                installation.directory,
                "node_modules",
                installation.receipt.packageName,
              ),
            ),
            manifest: installation.manifest,
            record: {
              digest: installation.generation,
              archiveSha256: installation.receipt.npmSha256,
              version: installation.receipt.version,
              installedAt: new Date().toISOString(),
              source: "local",
              packageName: installation.receipt.packageName,
            },
          };
          if (item.manifest.bundle)
            return await this.createPlan(
              {
                packageName: item.record.packageName,
                registry: this.source.registry,
                integrity:
                  "sha512-" +
                  createHash("sha512")
                    .update(await readFile(file))
                    .digest("base64"),
                manifest: item.manifest,
                url: "yomni-local:" + item.record.archiveSha256,
                sha256: item.record.archiveSha256,
                bytes: metadata.size,
                minHostVersion: "0.0.0",
                platforms: ["any"],
                notes: "",
              },
              signal,
              item,
            );
          await this.plugins.installPackage(item.folder, item.record, signal);
          await this.history(item).catch((cause) =>
            console.warn("[Plugin history]", cause),
          );
        } catch (cause) {
          throw this.failure(cause);
        } finally {
          const path = relative(resolve(this.root), staging);
          if (!path || path.startsWith("..") || isAbsolute(path))
            throw new Error("Unsafe import cleanup");
          await rm(staging, { recursive: true, force: true });
        }
      });
    } finally {
      if (this.packagePreparationState === preparation)
        this.packagePreparationState = undefined;
    }
  }
  private async pending(): Promise<Pending[]> {
    return pendingSchema.parse(
      await readJson(join(this.root, "pending.json"), {
        format: 1,
        batches: [],
      }),
    ).batches;
  }
  private savePending(batches: Pending[]) {
    return writeJson(
      join(this.root, "pending.json"),
      pendingSchema.parse({ format: 1, batches }),
    );
  }
  private async saveReviewedPending(
    next: Pending[],
    previous: Pending[],
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    await this.savePending(next);
    if (signal.aborted) {
      await this.savePending(previous);
      signal.throwIfAborted();
    }
  }
  cancelPending() {
    return this.exclusive(async () => {
      await this.savePending([]);
      await this.pruneCacheNow();
    });
  }
  pruneCache() {
    return this.exclusive(() => this.pruneCacheNow());
  }
  async forgetPackage(id: string) {
    idSchema.parse(id);
    return this.exclusive(async () => {
      if (
        this.plugins
          .packageCandidates()
          .some((item) => item.manifest.id === id && item.digest)
      )
        throw new Error("Cannot clear history for an installed package");
      await this.savePending(
        (await this.pending()).filter((batch) => !batch.ids.includes(id)),
      );
      await rm(join(this.root, "history", id + ".json"), { force: true });
      await this.pruneCacheNow();
    });
  }
  private async pruneCacheNow() {
    const signal = this.signal();
    signal.throwIfAborted();
    const generations = new Set<string>(),
      archives = new Set<string>();
    for (const entry of this.entries) archives.add(entry.sha256);
    await mkdir(this.root, { recursive: true });
    const cache = join(await realpath(this.root), "installations");
    const referenceDirectory = (directory: string) => {
      const name = relative(cache, resolve(directory))
        .replaceAll("\\", "/")
        .split("/")[0]!;
      if (/^[a-f0-9]{64}$/.test(name)) generations.add(name);
    };
    const reference = (item: Prepared | { record: PluginPackageRecord }) => {
      generations.add(item.record.digest);
      archives.add(item.record.archiveSha256);
    };
    for (const directory of [
      ...this.plugins.installationDirectories(),
      ...this.revisionLeases,
    ])
      referenceDirectory(directory);
    for (const item of this.plugins.packageCandidates())
      if (item.digest) {
        generations.add(item.digest);
        if (item.archiveSha256) archives.add(item.archiveSha256);
      }
    for (const batch of await this.pending())
      for (const item of batch.prepared) reference(item);
    for (const [token, saved] of this.plans) {
      if (
        saved.expires < Date.now() ||
        saved.account.aborted ||
        saved.fingerprint !== this.fingerprint() ||
        saved.source !== JSON.stringify(this.source)
      ) {
        this.plans.delete(token);
        continue;
      }
      for (const item of saved.prepared.values()) reference(item);
      for (const item of saved.plan.items)
        if (item.entry) archives.add(item.entry.sha256);
    }
    const histories = await readdir(join(this.root, "history")).catch(
      (error) => {
        if (error.code !== "ENOENT") throw error;
        return [] as string[];
      },
    );
    for (const name of histories)
      if (name.endsWith(".json"))
        for (const record of await this.versions(name.slice(0, -5)))
          reference({ record });
    // Revision preparations and failed installs also pin their original tarball.
    for (const generation of generations) {
      const file = join(cache, generation, "receipt.json");
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink())
        throw new Error("Invalid cache reference receipt");
      const text = await readFile(file);
      if (packageDigest(text) !== generation)
        throw new Error("Cache reference receipt changed");
      archives.add(hash.parse(JSON.parse(text.toString("utf8")).npmSha256));
    }
    await pruneInstallationCache({
      root: this.root,
      generations,
      archives,
      signal,
    });
  }
  async applyPending() {
    let batches: Pending[];
    try {
      batches = await this.pending();
    } catch (cause) {
      this.error =
        "待安装记录无效，已保留原版本 / Invalid pending record; previous versions retained";
      console.error(cause);
      return;
    }
    const retained: Pending[] = [];
    for (const batch of batches) {
      try {
        if (
          batch.baseline !== this.baseline(new Set(batch.ids)) ||
          (batch.automatic && !this.source.autoUpdate)
        )
          throw new Error("Pending installation baseline changed");
        resolveInstallPlan(
          batch.root,
          batch.entries,
          this.plugins.packageCandidates(),
          (value) =>
            compatible(
              value,
              this.hostVersion,
              `${process.platform}-${process.arch}`,
            ),
          this.plugins.installationBindings(),
        );
        for (const item of batch.prepared) {
          const directory = await realpath(
            join(this.root, "installations", item.record.digest),
          );
          const checked = relative(
            await realpath(join(this.root, "installations")),
            directory,
          );
          if (checked !== item.record.digest)
            throw new Error("Pending installation path changed");
          const verified = await readPluginInstallation(
            directory,
            item.record.digest,
          );
          if (!verified.ready)
            throw new Error(
              "Pending installation requires dependency preparation",
            );
          if (
            !isDeepStrictEqual(
              (await inspectPluginPackage(item.folder)).manifest,
              item.manifest,
            )
          )
            throw new Error("Pending installation declaration changed");
          const packageRoot = await realpath(
            join(directory, "node_modules", verified.receipt.packageName),
          );
          const expectedFolder = item.record.bundleId
            ? (
                await inspectBundleMembers(
                  packageRoot,
                  directory,
                  verified.manifest,
                )
              ).find(
                (member) =>
                  member.manifest.id === item.manifest.id &&
                  member.packageName === item.record.packageName,
              )?.folder
            : packageRoot;
          if (
            !expectedFolder ||
            expectedFolder !== (await realpath(item.folder))
          )
            throw new Error("Pending installation path changed");
          if (batch.automatic) {
            const current = this.plugins
              .packageCandidates()
              .find((value) => value.manifest.id === item.manifest.id);
            if (
              !current?.granted ||
              current.packageName !== item.record.packageName ||
              current.registry !== item.record.registry ||
              !samePluginApproval(current.manifest, item.manifest)
            )
              throw new Error("Automatic update requires new approval");
          }
        }
        await this.plugins.installPackages(
          batch.prepared,
          batch.approvals,
          undefined,
          this.signal(),
        );
      } catch (cause) {
        retained.push(batch);
        this.error =
          "待安装更新未应用，已保留原版本 / Pending update retained; previous version remains available";
        console.error("[Pending plugin installation]", cause);
      }
    }
    await this.savePending(retained);
  }
  applyPendingNow() {
    return this.exclusive(async () => {
      await this.applyPending();
      if ((await this.pending()).length)
        throw new HostError(
          "INVALID_STATE",
          "plugin-install",
          "部分更新未能应用，旧版本仍可使用。请检查插件状态后重试 / Some updates could not be applied; the previous versions remain available",
          false,
        );
    });
  }
  async checkUpdates() {
    if (!this.source.autoUpdate) return;
    await this.snapshot(true);
    await this.exclusive(async () => {
      for (const current of this.plugins.packageCandidates()) {
        if (
          !current.digest ||
          !current.granted ||
          !current.packageName ||
          current.bundleId ||
          (current.source !== "npm" && current.source !== "github") ||
          (current.source === "npm" &&
            current.registry !== this.source.registry)
        )
          continue;
        const entry = this.entries.find(
          (item) =>
            item.manifest.id === current.manifest.id &&
            item.packageName === current.packageName &&
            (current.source === "github"
              ? item.github?.repository === current.repository
              : !item.github && item.registry === current.registry),
        );
        if (
          !entry ||
          compareVersions(entry.manifest.version, current.manifest.version) <=
            0 ||
          !samePluginApproval(current.manifest, entry.manifest)
        )
          continue;
        try {
          const pending = await this.pending();
          if (
            pending.some((batch) =>
              batch.prepared.some(
                (item) => item.manifest.id === entry.manifest.id,
              ),
            )
          )
            continue;
          if (entry.manifest.bundle) {
            const review = await this.createPlan(entry);
            const saved = this.plans.get(review.token)!;
            this.plans.delete(review.token);
            if (
              review.dependencyBuilds?.length ||
              review.items.some((item) => {
                const previous = this.plugins
                  .packageCandidates()
                  .find(
                    (candidate) => candidate.manifest.id === item.manifest.id,
                  );
                return (
                  !previous?.granted ||
                  !samePluginApproval(previous.manifest, item.manifest)
                );
              })
            )
              continue;
            const prepared = review.items
              .filter((item) => item.action !== "reuse")
              .map((item) => saved.prepared.get(item.manifest.id)!);
            const ids = review.items.map((item) => item.manifest.id);
            await this.saveReviewedPending(
              [
                ...pending,
                {
                  id: randomUUID(),
                  root: entry,
                  entries: review.items.flatMap((item) =>
                    item.entry ? [item.entry] : [],
                  ),
                  prepared,
                  approvals: [],
                  baseline: this.baseline(new Set(ids)),
                  ids,
                  automatic: true,
                },
              ],
              pending,
              this.signal(),
            );
            for (const item of prepared) await this.history(item);
            continue;
          }
          const plan = resolveInstallPlan(
            entry,
            this.entries,
            this.plugins.packageCandidates(),
            (value) =>
              compatible(
                value,
                this.hostVersion,
                `${process.platform}-${process.arch}`,
              ),
            this.plugins.installationBindings(),
          );
          if (
            plan.some(
              (item) =>
                item.manifest.id !== entry.manifest.id &&
                item.action !== "reuse",
            )
          )
            continue;
          const signal = this.signal();
          const prepared = await this.prepare(entry, signal);
          await this.saveReviewedPending(
            [
              ...pending,
              {
                id: randomUUID(),
                root: entry,
                entries: [entry],
                prepared: [prepared],
                approvals: [],
                baseline: this.baseline(
                  new Set(plan.map((item) => item.manifest.id)),
                ),
                ids: plan.map((item) => item.manifest.id),
                automatic: true,
              },
            ],
            pending,
            signal,
          );
          await this.history(prepared).catch((cause) => console.warn(cause));
        } catch (cause) {
          this.error =
            "更新准备失败，当前插件仍可使用 / Update preparation failed; current plugin remains available";
          console.warn(cause);
        }
      }
    });
  }
  start() {
    if (this.lifetime.signal.aborted) this.lifetime = new AbortController();
    if (this.timer) clearInterval(this.timer);
    if (this.cacheTimer) clearTimeout(this.cacheTimer);
    this.cacheTimer = setTimeout(() => {
      void this.pruneCache().catch((cause) =>
        console.warn("[Plugin cache]", cause),
      );
    }, 30_000);
    this.cacheTimer.unref();
    if (this.source.autoUpdate)
      void this.checkUpdates().catch((cause) => console.warn(cause));
    this.timer = setInterval(
      () => {
        if (this.source.autoUpdate)
          void this.checkUpdates().catch((cause) => console.warn(cause));
      },
      6 * 60 * 60 * 1000,
    );
    this.timer.unref();
  }
  stop() {
    if (this.cacheTimer) clearTimeout(this.cacheTimer);
    this.cacheTimer = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.lifetime.abort();
    this.plans.clear();
  }
}
