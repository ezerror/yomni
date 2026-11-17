import type { PluginManifest, PluginPermission } from "./plugins";
import type { HostResult } from "./host-result";

export interface PluginMarketSource {
  registry: string;
  packages: string[];
  /** GitHub repositories serving plugin-release.json and a standard plugin tarball. */
  repositories?: string[] | undefined;
  autoUpdate?: boolean | undefined;
}
export interface PluginMarketEntry {
  packageName: string;
  registry: string;
  integrity: string;
  compatibilityIssues?: string[] | undefined;
  manifest: PluginManifest;
  url: string;
  sha256: string;
  bytes: number;
  minHostVersion: string;
  platforms: string[];
  notes: string;
  github?: { repository: string; tag: string; asset: string } | undefined;
}
export interface PluginInstallProgress {
  id: string;
  rootId: string;
  phase:
    | "queued"
    | "downloading"
    | "verifying"
    | "installing"
    | "completed"
    | "failed";
  received: number;
  total: number;
  error?: string;
}
export interface PluginPackagePreparation {
  phase: "checking" | "preparing" | "cancelling";
  packageName?: string;
}
export interface PluginMarketSnapshot {
  installations?: PluginInstallProgress[];
  source: PluginMarketSource;
  entries: PluginMarketEntry[];
  fetchedAt?: string;
  error?: string;
  hostVersion: string;
  platform: string;
  capabilities?: Readonly<Record<string, number>>;
  pendingUpdates?: { id: string; version: string }[];
}
export interface PluginPackageRecord {
  /** Member bytes are owned by this bundle installation generation. */
  bundleId?: string | undefined;
  digest: string;
  archiveSha256: string;
  version: string;
  installedAt: string;
  source: "npm" | "github" | "local";
  packageName: string;
  registry?: string | undefined;
  repository?: string | undefined;
}
export interface PluginInstallPlanItem {
  manifest: PluginManifest;
  action: "install" | "update" | "reuse";
  permissions: PluginPermission[];
  reviewRequired: boolean;
  entry?: PluginMarketEntry;
  previousVersion?: string;
}
export interface PluginInstallPlan {
  /** Exact dependency packages whose pnpm install builds need confirmation. */
  dependencyBuilds?: { pluginId: string; packages: string[] }[];
  token: string;
  rootId: string;
  items: PluginInstallPlanItem[];
  /** Kept for existing clients; reviewed package updates apply in the current process. */
  restartRequired: boolean;
}
export interface PluginMarketApi {
  installationProgress(): Promise<PluginInstallProgress[]>;
  packagePreparation(): Promise<PluginPackagePreparation | null>;
  cancelPackagePreparation(): Promise<HostResult<void>>;
  planInstall(
    id: string,
    digest: string,
  ): Promise<HostResult<PluginInstallPlan>>;
  confirmInstall(token: string): Promise<HostResult<void>>;
  discardInstallPlan(token: string): Promise<HostResult<void>>;
  snapshot(refresh?: boolean): Promise<PluginMarketSnapshot>;
  addPackage(selector: string): Promise<HostResult<void>>;
  checkUpdates(): Promise<HostResult<void>>;
  cancelPending(): Promise<HostResult<void>>;
  applyPendingNow(): Promise<HostResult<void>>;
  configure(source: PluginMarketSource): Promise<HostResult<void>>;
  importPackage(): Promise<HostResult<PluginInstallPlan | undefined>>;
  rollback(id: string, digest: string): Promise<HostResult<void>>;
  versions(id: string): Promise<HostResult<PluginPackageRecord[]>>;
}
