export * from "./storage";
export const STORAGE_USAGE_CONTRACT = {
  contract: "yomni.storage-usage.query",
  apiVersion: 1,
  transport: "clone",
} as const;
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
