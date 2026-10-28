export const STORAGE_CATEGORIES = [
  "chats",
  "attachments",
  "plugins",
  "workspaces",
  "worktrees",
  "electron",
  "cache",
  "logs",
  "other",
] as const;
export type StorageCategory = (typeof STORAGE_CATEGORIES)[number];
export interface StorageUsage {
  totalBytes: number;
  categories: readonly { category: StorageCategory; bytes: number }[];
  measuredAt: number;
}
export interface StorageSnapshot {
  status: "scanning" | "ready" | "error";
  usage: StorageUsage | null;
}
