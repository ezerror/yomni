import type { FileSnapshotResult } from "@modera/contracts";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "@modera/plugin-sdk/workspace-fs";
import {
  dirname,
  basename,
  join,
  isRemotePath,
} from "@modera/plugin-sdk/workspace-path";
import { remoteTransport } from "@modera/plugin-sdk/workspace-transport";

const LIMIT = 2 * 1024 * 1024;
const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
type RemoteVersion = { exists: boolean; mode?: number };
type FileSnapshot = FileSnapshotResult;
export type AuthorizeFile = (
  path: string,
  write: boolean,
  cleanup?: boolean,
) => Promise<string>;
const identity = (s: {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  nlink: number;
  mode: number;
}) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.nlink, s.mode].join(":");

/** Binary snapshots and optimistic multi-file commits, independent of plugin business rules. */
export class FileTransactions {
  // Serialize overlapping batches across callers; disjoint files remain concurrent.
  private tails = new Map<string, Promise<void>>();

  async snapshot(
    path: string,
    signal: AbortSignal,
    maxBytes = LIMIT,
    stagingLink = false,
  ): Promise<FileSnapshot | null> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > LIMIT)
      throw new Error("Invalid snapshot byte limit");
    signal.throwIfAborted();
    if (isRemotePath(path)) {
      const value = (await remoteTransport().file("readVersion", [
        path,
        { maxBytes },
      ])) as { content: Buffer | null; version: RemoteVersion };
      signal.throwIfAborted();
      if (!value.version.exists) return null;
      if (!value.content || value.content.length > maxBytes)
        throw new Error("Snapshot exceeds byte limit");
      return {
        content: value.content.toString("base64"),
        version: JSON.stringify(value.version),
        mode: value.version.mode!,
        size: value.content.length,
      };
    }
    let handle;
    try {
      handle = await fs.open(path, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      const before = await handle.stat();
      if (
        !before.isFile() ||
        before.size > maxBytes ||
        (stagingLink
          ? before.nlink < 1 || before.nlink > 2
          : before.nlink !== 1) ||
        ![before.dev, before.ino, before.nlink, before.ctimeMs].every(
          Number.isFinite,
        )
      )
        throw new Error(
          "Expected a regular single-link file within snapshot byte limit",
        );
      const bytes = Buffer.alloc(maxBytes + 1);
      let count = 0;
      while (count < bytes.length) {
        signal.throwIfAborted();
        const part = await handle.read(
          bytes,
          count,
          bytes.length - count,
          count,
        );
        if (!part.bytesRead) break;
        count += part.bytesRead;
      }
      const after = await handle.stat();
      const target = await fs.stat(path);
      if (
        count > maxBytes ||
        count !== before.size ||
        identity(before) !== identity(after) ||
        identity(before) !== identity(target)
      )
        throw new Error("File changed while reading snapshot");
      signal.throwIfAborted();
      const data = bytes.subarray(0, count);
      return {
        content: data.toString("base64"),
        version: JSON.stringify([identity(before), digest(data)]),
        mode: before.mode,
        size: count,
      };
    } finally {
      await handle.close();
    }
  }

  async commit(
    input: Record<string, unknown>,
    signal: AbortSignal,
    authorize: AuthorizeFile,
  ) {
    const raw = input.changes as {
      path: string;
      expectedVersion: string | null;
      content: string;
    }[];
    const observed = (input.observed ?? []) as {
      path: string;
      expectedVersion: string | null;
    }[];
    if (
      !Array.isArray(raw) ||
      !raw.length ||
      raw.length > 16 ||
      !Array.isArray(observed) ||
      observed.length > 16
    )
      throw new Error("Expected 1–16 changes and at most 16 observations");
    let total = 0;
    const changes = await Promise.all(
      raw.map(async (item) => {
        if (
          typeof item.content !== "string" ||
          item.content.length > Math.ceil(LIMIT / 3) * 4 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
            item.content,
          )
        )
          throw new Error("Expected bounded base64 content");
        const bytes = Buffer.from(item.content, "base64");
        total += bytes.length;
        if (bytes.length > LIMIT || total > 8 * LIMIT)
          throw new Error("Commit exceeds byte limit");
        return { ...item, path: await authorize(item.path, true), bytes };
      }),
    );
    const observations = await Promise.all(
      observed.map(async (item) => ({
        ...item,
        path: await authorize(item.path, false),
      })),
    );
    const key = (path: string) =>
      !isRemotePath(path) && process.platform === "win32"
        ? path.toLowerCase()
        : path;
    const keys = [
      ...new Set([...changes, ...observations].map((c) => key(c.path))),
    ];
    if (new Set(changes.map((c) => key(c.path))).size !== changes.length)
      throw new Error("Duplicate commit target");
    const waiting = keys.map((k) => this.tails.get(k));
    let release!: () => void;
    const barrier = new Promise<void>((done) => {
      release = done;
    });
    for (const k of keys) this.tails.set(k, barrier);
    try {
      await Promise.all(waiting);
      signal.throwIfAborted();
      return await this.apply(changes, observations, signal, authorize);
    } finally {
      release();
      for (const k of keys)
        if (this.tails.get(k) === barrier) this.tails.delete(k);
    }
  }

  private async apply(
    changes: { path: string; expectedVersion: string | null; bytes: Buffer }[],
    observations: { path: string; expectedVersion: string | null }[],
    signal: AbortSignal,
    authorize: AuthorizeFile,
  ) {
    const parents: string[] = [];
    const staged: {
      path: string;
      bytes: Buffer;
      before: FileSnapshot | null;
      temporary?: string;
      committed: boolean;
      publishedIdentity?: string;
      remoteVersion?: RemoteVersion;
    }[] = [];
    const verify = async (
      item: { path: string; expectedVersion: string | null },
      write: boolean,
    ) => {
      signal.throwIfAborted();
      if ((await authorize(item.path, write)) !== item.path)
        throw new Error("File path changed since preview");
      const snapshot = await this.snapshot(item.path, signal);
      if ((snapshot?.version ?? null) !== item.expectedVersion)
        throw new Error("File changed since preview; generate a new preview");
      return snapshot;
    };
    const verifyAll = async () => {
      for (const item of observations) await verify(item, false);
      for (const item of changes) await verify(item, true);
    };
    const ensureParent = async (path: string): Promise<void> => {
      try {
        if (!(await fs.stat(path)).isDirectory())
          throw new Error("Expected directory parent");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await ensureParent(dirname(path));
        signal.throwIfAborted();
        if ((await authorize(path, true)) !== path)
          throw new Error("Parent path changed");
        try {
          await fs.mkdir(path);
          parents.push(path);
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
        }
        if (
          !(await fs.stat(path)).isDirectory() ||
          (await fs.realpath(path)) !== path
        )
          throw new Error("Parent path changed");
      }
    };
    try {
      await verifyAll();
      for (const change of changes) {
        const before = await verify(change, true);
        await ensureParent(dirname(change.path));
        const item = {
          path: change.path,
          bytes: change.bytes,
          before,
          committed: false,
        } as (typeof staged)[number];
        staged.push(item);
        if (isRemotePath(change.path)) continue;
        const temporary = join(
          dirname(change.path),
          `.${basename(change.path)}.${randomUUID()}.tmp`,
        );
        if ((await authorize(temporary, true)) !== temporary)
          throw new Error("Staging path changed");
        const handle = await fs.open(
          temporary,
          "wx",
          before ? before.mode & 0o777 : 0o666,
        );
        item.temporary = temporary;
        try {
          const info = await handle.stat();
          item.publishedIdentity = `${info.dev}:${info.ino}`;
          await handle.writeFile(change.bytes);
          if (before) await handle.chmod(before.mode & 0o777);
          await handle.sync();
        } finally {
          await handle.close();
        }
      }
      await verifyAll();
      for (let index = 0; index < staged.length; index++) {
        const item = staged[index]!;
        await verify(changes[index]!, true);
        if (isRemotePath(item.path)) {
          try {
            const value = (await remoteTransport().file("writeVersion", [
              item.path,
              {
                content: item.bytes,
                expectedVersion: item.before
                  ? JSON.parse(item.before.version)
                  : { exists: false },
                signal,
                mode: item.before?.mode,
              },
            ])) as { version: RemoteVersion };
            item.remoteVersion = value.version;
          } catch (error) {
            if ((error as { sideEffect?: string }).sideEffect === "possible")
              item.committed = true;
            throw error;
          }
        } else if (item.before) await fs.rename(item.temporary!, item.path);
        else await fs.link(item.temporary!, item.path);
        item.committed = true;
        signal.throwIfAborted();
      }
      return { applied: true, count: changes.length };
    } catch (error) {
      const failures: string[] = [];
      // Rollback never follows a replaced path or overwrites externally changed bytes.
      for (const item of [...staged].reverse()) {
        if (!item.committed) continue;
        let backup: string | undefined;
        try {
          if ((await authorize(item.path, true, true)) !== item.path)
            throw new Error("Rollback path changed");
          const current = await this.snapshot(
            item.path,
            new AbortController().signal,
            LIMIT,
            !item.before,
          );
          if (
            !current ||
            digest(Buffer.from(current.content, "base64")) !==
              digest(item.bytes)
          )
            throw new Error("External change prevents rollback");
          if (isRemotePath(item.path)) {
            if (
              !item.remoteVersion ||
              current.version !== JSON.stringify(item.remoteVersion)
            )
              throw new Error("Remote outcome unconfirmed");
            if (item.before)
              await remoteTransport().file("writeVersion", [
                item.path,
                {
                  content: Buffer.from(item.before.content, "base64"),
                  expectedVersion: item.remoteVersion,
                },
              ]);
            else await fs.unlink(item.path);
          } else {
            const info = await fs.stat(item.path);
            if (`${info.dev}:${info.ino}` !== item.publishedIdentity)
              throw new Error("External replacement prevents rollback");
            if (item.before) {
              backup = join(
                dirname(item.path),
                `.${basename(item.path)}.${randomUUID()}.tmp`,
              );
              if ((await authorize(backup, true, true)) !== backup)
                throw new Error("Rollback staging path changed");
              const handle = await fs.open(
                backup,
                "wx",
                item.before.mode & 0o777,
              );
              try {
                await handle.writeFile(
                  Buffer.from(item.before.content, "base64"),
                );
                await handle.chmod(item.before.mode & 0o777);
                await handle.sync();
              } finally {
                await handle.close();
              }
              await fs.rename(backup, item.path);
            } else await fs.unlink(item.path);
          }
        } catch {
          failures.push(item.path);
        } finally {
          if (backup) await fs.unlink(backup).catch(() => {});
        }
      }
      if (failures.length)
        throw new Error(
          `Write failed; rollback unconfirmed for ${failures.join(", ")}; reload before retrying`,
          { cause: error },
        );
      throw error;
    } finally {
      for (const item of staged)
        if (item.temporary) await fs.unlink(item.temporary).catch(() => {});
      for (const parent of parents.reverse())
        await fs.rmdir(parent).catch(() => {});
    }
  }
}
