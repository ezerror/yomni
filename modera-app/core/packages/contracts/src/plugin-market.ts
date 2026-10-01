import type { PluginManifest } from "./plugins";
import type { HostResult } from "./host-result";

export interface PluginMarketSource {
  url: string;
  publicKey: string;
}
export interface PluginMarketEntry {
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
}
export interface PluginPackageRecord {
  digest: string;
  version: string;
  installedAt: string;
  source: string;
}
export interface PluginMarketApi {
  snapshot(refresh?: boolean): Promise<PluginMarketSnapshot>;
  configure(source: PluginMarketSource): Promise<HostResult<void>>;
  install(id: string, digest: string): Promise<HostResult<void>>;
  importPackage(): Promise<HostResult<void>>;
  rollback(id: string, digest: string): Promise<HostResult<void>>;
  versions(id: string): Promise<HostResult<PluginPackageRecord[]>>;
}
