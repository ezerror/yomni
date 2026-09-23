import type { PluginManifest } from "./plugins";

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
  configure(source: PluginMarketSource): Promise<void>;
  install(id: string, digest: string): Promise<void>;
  importPackage(): Promise<void>;
  rollback(id: string, digest: string): Promise<void>;
  versions(id: string): Promise<PluginPackageRecord[]>;
}
