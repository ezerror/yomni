import { mkdir, readFile, lstat } from "node:fs/promises";
import { join, relative } from "node:path";
import type { PluginLifetime } from "@anypal/contracts/plugin-lifetime";
import type {
  DirectoryGrantLease,
  DirectoryGrantScope,
} from "@anypal/contracts/directory-grants";
import { DirectoryGrantsClient } from "@anypal/plugin-sdk/directory-grants";
import { directoryId } from "./directories";
import { writeAtomicText } from "./files";

interface SourceDirectory {
  scope: DirectoryGrantScope & { sessionId: string };
  path: string;
  lease?: DirectoryGrantLease;
}
/** Visualize owns the layout and persisted source roots; the platform only leases existing directories. */
export class VisualizationDirectories {
  private readonly entries = new Map<string, SourceDirectory>();
  private queue = Promise.resolve();
  constructor(
    private readonly root: string,
    private readonly grants: DirectoryGrantsClient,
    private readonly lifetime: PluginLifetime,
  ) {
    lifetime.defer(() => {
      for (const entry of this.entries.values()) entry.lease?.release();
    });
  }
  private key(scope: DirectoryGrantScope) {
    return JSON.stringify([scope.projectId ?? null, scope.sessionId]);
  }
  private async lease(entry: SourceDirectory) {
    if (entry.lease && !entry.lease.signal.aborted) return;
    const path = join(entry.path, "sources");
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new Error("Visualization source directory unavailable");
    entry.lease = await this.grants.grant({ path, scope: entry.scope });
  }
  async initialize(): Promise<void> {
    let raw: SourceDirectory[];
    try {
      raw = JSON.parse(
        await readFile(join(this.root, "directories.json"), "utf8"),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of raw) {
      if (
        !entry.scope?.sessionId ||
        !/^\d{4}[\\/]\d{2}[\\/]\d{2}[\\/][^\\/]+$/.test(
          relative(this.root, entry.path),
        ) ||
        entry.path !== join(this.root, relative(this.root, entry.path)) ||
        !entry.path.endsWith(directoryId(entry.scope.sessionId))
      )
        throw new Error("Visualization directory index invalid");
      const restored: SourceDirectory = {
        scope: entry.scope,
        path: entry.path,
      };
      try {
        await this.lease(restored);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      this.entries.set(this.key(entry.scope), restored);
    }
  }
  async directory(
    scope: DirectoryGrantScope & { sessionId: string },
    signal: AbortSignal,
  ) {
    const operation = this.queue.then(async () => {
      signal.throwIfAborted();
      this.lifetime.signal.throwIfAborted();
      const key = this.key(scope);
      let entry = this.entries.get(key);
      if (!entry) {
        const date = new Date();
        entry = {
          scope: { ...scope },
          path: join(
            this.root,
            String(date.getFullYear()),
            String(date.getMonth() + 1).padStart(2, "0"),
            String(date.getDate()).padStart(2, "0"),
            directoryId(scope.sessionId),
          ),
        };
        await mkdir(join(entry.path, "sources"), { recursive: true });
        this.entries.set(key, entry);
      }
      await this.lease(entry);
      await writeAtomicText(
        join(this.root, "directories.json"),
        JSON.stringify(
          [...this.entries.values()].map(({ scope, path }) => ({
            scope,
            path,
          })),
        ),
      );
      signal.throwIfAborted();
      return { path: entry.path, writablePath: join(entry.path, "sources") };
    });
    this.queue = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }
}
