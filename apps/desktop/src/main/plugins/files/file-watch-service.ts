import { watch, type FSWatcher } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname } from "node:path";

export interface FileChangeBatch {
  cursor: string;
  paths: string[];
  reset: boolean;
  mode: "native" | "poll";
}
type Entry = {
  id: string;
  revision: number;
  watcher: FSWatcher;
  changes: { revision: number; path: string }[];
  listeners: Set<() => void>;
  idle?: ReturnType<typeof setTimeout>;
  batch?: ReturnType<typeof setTimeout>;
  error?: unknown;
  close(): void;
};

/** Shared native subscriptions; calls wait for events rather than rescanning disks. */
export class FileWatchService {
  private readonly entries = new Map<string, Entry>();
  close() {
    for (const entry of this.entries.values()) entry.close();
  }
  /** An opaque, nonblocking version. Unlike the path stream it must observe
   * ignored subtrees too: callers may display tracked files in them. */
  async treeRevision(key: string, path: string, signal: AbortSignal, lifetime: AbortSignal) {
    const id = "revision:" + key;
    if (!this.entries.has(id)) {
      const idle = [...this.entries.keys()].filter(name => name.startsWith("revision:"));
      if (idle.length >= 8) this.entries.get(idle[0]!)?.close();
    }
    const version = await this.changes(id, path, true, undefined, signal, lifetime, true);
    return version.cursor;
  }
  async changes(
    key: string,
    path: string,
    directory: boolean,
    cursor: unknown,
    signal: AbortSignal,
    lifetime: AbortSignal,
    versionOnly = false,
  ): Promise<FileChangeBatch> {
    signal.throwIfAborted();
    lifetime.throwIfAborted();
    let entry = this.entries.get(key);
    if (!entry) {
      const listeners = new Set<() => void>();
      const watcher = watch(directory ? path : dirname(path), {
        recursive: directory,
        persistent: false,
      });
      const dispose = () => {
        clearTimeout(entry!.idle);
        clearTimeout(entry!.batch);
        watcher.close();
        lifetime.removeEventListener("abort", dispose);
        if (this.entries.get(key) === entry) this.entries.delete(key);
        for (const listener of listeners) listener();
      };
      entry = {
        id: randomUUID(),
        revision: 0,
        watcher,
        changes: [],
        listeners,
        close: dispose,
      };
      this.entries.set(key, entry);
      lifetime.addEventListener("abort", dispose, { once: true });
      const current = entry;
      watcher.on("change", (_event, filename) => {
        if (this.entries.get(key) !== current) return;
        if (versionOnly) { current.revision++; return; }
        const name = filename?.toString().replace(/\\/g, "/") ?? "";
        if (!directory && name && name !== basename(path)) return;
        if (
          /(^|\/)(node_modules|\.cache)(\/|$)|(^|\/)\.git\/(objects|logs)(\/|$)/.test(
            name,
          )
        )
          return;
        const safe =
          !name.split("/").includes("..") && !name.startsWith("/") ? name : "";
        current.changes.push({
          revision: ++current.revision,
          path: directory ? safe : "",
        });
        if (current.changes.length > 512)
          current.changes.splice(0, current.changes.length - 512);
        // Atomic writes commonly emit several notifications. Keep one wakeup per burst.
        if (!current.batch)
          current.batch = setTimeout(() => {
            delete current.batch;
            for (const listener of listeners) listener();
          }, 75);
      });
      watcher.on("error", (error) => {
        current.error = error;
        dispose();
      });
    }
    const current = entry;
    clearTimeout(current.idle);
    const prefix = current.id + ":";
    const revision =
      typeof cursor === "string" && cursor.startsWith(prefix)
        ? Number(cursor.slice(prefix.length))
        : -1;
    const initial =
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      revision > current.revision;
    try {
      if (!initial && current.revision === revision)
        await new Promise<void>((resolve, reject) => {
          const finish = () => {
            clearTimeout(timer);
            current.listeners.delete(finish);
            signal.removeEventListener("abort", abort);
            resolve();
          };
          const abort = () => {
            finish();
            reject(signal.reason);
          };
          const timer = setTimeout(finish, 1500);
          current.listeners.add(finish);
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
        });
      signal.throwIfAborted();
      lifetime.throwIfAborted();
      if (this.entries.get(key) !== current)
        throw current.error ?? new Error("File subscription ended");
      const reset =
        initial || revision < (current.changes[0]?.revision ?? 0) - 1;
      return {
        cursor: prefix + current.revision,
        paths: reset
          ? []
          : [
              ...new Set(
                current.changes
                  .filter((item) => item.revision > revision)
                  .map((item) => item.path),
              ),
            ],
        reset,
        mode: "native",
      };
    } finally {
      if (this.entries.get(key) === current && !current.listeners.size)
        current.idle = setTimeout(() => current.close(), versionOnly ? 60000 : 3000).unref();
    }
  }
}

/** Remote transports without notifications use a bounded, cancellable heartbeat. */
export async function pollFileChanges(
  signal: AbortSignal,
): Promise<FileChangeBatch> {
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 2500);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  return { cursor: "poll", paths: [], reset: true, mode: "poll" };
}
