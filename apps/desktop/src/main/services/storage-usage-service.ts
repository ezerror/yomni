import { lstat, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  STORAGE_CATEGORIES,
  type StorageCategory,
  type StorageSnapshot,
  type StorageUsage,
} from "@anypal/contracts";

/** A file belongs to exactly one category. Paths outside the new layout are other. */
export function storageCategory(root: string, path: string): StorageCategory {
  const parts = relative(root, path).split(sep);
  if (parts[0] === "data" && parts[1] === "conversations")
    return parts[2] === "attachments" ? "attachments" : "chats";
  if (parts[0] === "data" && parts[1] === "plugins") return "plugins";
  if (parts[0] === "workspaces")
    return parts[1] === "worktrees" || parts[1] === "task-worktrees"
      ? "worktrees"
      : "workspaces";
  if (parts[0] === "runtime" && parts[1] === "electron") return "electron";
  if (parts[0] === "cache") return "cache";
  if (parts[0] === "logs") return "logs";
  return "other";
}

/** Scan file lengths without reading contents or following symbolic links. */
export async function measureStorage(root: string): Promise<StorageUsage> {
  const bytes = Object.fromEntries(
    STORAGE_CATEGORIES.map((category) => [category, 0]),
  ) as Record<StorageCategory, number>;
  const pending = [root];
  let visited = 0;
  while (pending.length) {
    const path = pending.pop()!;
    let info;
    try {
      info = await lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && path !== root)
        continue;
      throw error;
    }
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      let names: string[];
      try {
        names = await readdir(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT" && path !== root)
          continue;
        throw error;
      }
      for (const name of names) pending.push(join(path, name));
    } else if (info.isFile()) bytes[storageCategory(root, path)] += info.size;
    if (++visited % 128 === 0) await yieldToEventLoop();
  }
  const categories = STORAGE_CATEGORIES.map((category) => ({
    category,
    bytes: bytes[category],
  }));
  return {
    totalBytes: categories.reduce((sum, item) => sum + item.bytes, 0),
    categories,
    measuredAt: Date.now(),
  };
}

export class StorageUsageService {
  private state: StorageSnapshot = { status: "scanning", usage: null };
  private pending: Promise<void> | undefined;
  private started = false;
  constructor(private readonly root: string) {}
  read(): StorageSnapshot {
    if (!this.started) this.refresh();
    return this.state;
  }
  refresh(): StorageSnapshot {
    if (this.pending) return this.state;
    this.started = true;
    this.state = { ...this.state, status: "scanning" };
    this.pending = measureStorage(this.root)
      .then(
        (usage) => {
          this.state = { status: "ready", usage };
        },
        (error) => {
          console.warn("[Storage] Scan failed", error);
          this.state = { ...this.state, status: "error" };
        },
      )
      .finally(() => {
        this.pending = undefined;
      });
    return this.state;
  }
}
