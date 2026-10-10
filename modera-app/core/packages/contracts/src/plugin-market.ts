import type { PluginManifest } from "./plugins";
import type { HostResult } from "./host-result";

export interface PluginMarketSource {
  url: string;
  publicKey: string;
  mode?: "github" | "signed" | undefined;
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
export interface PluginMarketSnapshot {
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
export interface PluginMarketApi {
  snapshot(refresh?: boolean): Promise<PluginMarketSnapshot>;
  addRepository(repository: string): Promise<HostResult<void>>;
  checkUpdates(): Promise<HostResult<void>>;
  configure(source: PluginMarketSource): Promise<HostResult<void>>;
  install(id: string, digest: string): Promise<HostResult<void>>;
  importPackage(): Promise<HostResult<void>>;
  rollback(id: string, digest: string): Promise<HostResult<void>>;
  versions(id: string): Promise<HostResult<PluginPackageRecord[]>>;
}
