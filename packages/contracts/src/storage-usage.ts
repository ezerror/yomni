export * from "./storage";

/** Owners expose their storage through this contract; consumers never infer plugin paths. */
export const STORAGE_PROVIDER_CONTRACT = {
  contract: "yomni.storage.provider",
  apiVersion: 1,
  transport: "clone" as const,
};
export interface StorageArea {
  id: string;
  title: string;
  locales?: Record<string, string>;
  kind: "directory" | "cache";
  path: string;
  bytes?: number;
  configurable?: boolean;
  clearable?: boolean;
  restart?: boolean;
  /** Required decision information, translated by the owner. */
  consequence?: string;
  consequenceLocales?: Record<string, string>;
}
export const STORAGE_USAGE_CONTRACT = {
  contract: "yomni.storage-usage.query",
  apiVersion: 1,
  transport: "clone",
} as const;
/** workspaceUsage measures logical file lengths under a registered local project's directory. */
export type WorkspaceStorageUsage =
  | { readonly bytes: number; readonly measuredAt: number }
  | { readonly unavailable: true };

export const NATIVE_STORAGE_USAGE_CONTRACT = {
  contract: "yomni.platform.storage-usage",
  apiVersion: 1,
  transport: "clone",
} as const;
export interface NativeStorageBucket {
  kind: "plugin" | "native";
  id: string;
  owner?: string;
  bytes: number;
}
export interface NativeStorageUsage {
  totalBytes: number;
  buckets: NativeStorageBucket[];
  measuredAt: number;
}

export const STORAGE_MANAGEMENT_CONTRACT = {
  contract: "yomni.storage.management",
  apiVersion: 1,
  transport: "clone" as const,
};

/** A storage owner may return an actionable reason when the request is blocked. */
export type StorageConfigureBlockedReason = "registered-worktrees";
export type StorageConfigureResult =
  | { cancelled: true }
  | { blockedReason: StorageConfigureBlockedReason }
  | void;

export const NATIVE_STORAGE_LOCATIONS_CONTRACT = {
  contract: "yomni.platform.storage-locations",
  apiVersion: 1,
  transport: "clone" as const,
};
