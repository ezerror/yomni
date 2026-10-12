import type { PluginManifest, PluginPermission } from "./plugins";
import type { HostResult } from "./host-result";

export interface PluginMarketSource {
  mode?: "github" | undefined;
  repositories?: string[] | undefined;
  autoUpdate?: boolean | undefined;
}
export interface PluginMarketEntry {
  repository?: string;
  tag?: string;
  assetApiUrl?: string;
  compatibilityIssues?: string[];
  manifest: PluginManifest;
  url: string;
  sha256: string;
  bytes: number;
  minHostVersion: string;
  maxHostVersion: string;
  platforms: string[];
  notes: string;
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
  digest: string;
  version: string;
  installedAt: string;
  source: string;
  repository?: string;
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
  token: string;
  rootId: string;
  items: PluginInstallPlanItem[];
  restartRequired: boolean;
}
export interface PluginMarketApi {
  installationProgress(): Promise<PluginInstallProgress[]>;
  planInstall(
    id: string,
    digest: string,
  ): Promise<HostResult<PluginInstallPlan>>;
  confirmInstall(token: string): Promise<HostResult<void>>;
  snapshot(refresh?: boolean): Promise<PluginMarketSnapshot>;
  addRepository(repository: string): Promise<HostResult<void>>;
  checkUpdates(): Promise<HostResult<void>>;
  cancelPending(): Promise<HostResult<void>>;
  configure(source: PluginMarketSource): Promise<HostResult<void>>;
  install(id: string, digest: string): Promise<HostResult<void>>;
  importPackage(): Promise<HostResult<void>>;
  rollback(id: string, digest: string): Promise<HostResult<void>>;
  versions(id: string): Promise<HostResult<PluginPackageRecord[]>>;
}
