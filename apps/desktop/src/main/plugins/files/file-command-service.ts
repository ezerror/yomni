import { FileTransactions } from "./file-transactions";
import { registerFileChatCommand } from "./file-chat-command";
import { FileWatchService, pollFileChanges } from "./file-watch-service";
import { randomUUID } from "node:crypto";
import {
  FILE_COMMAND_DEFINITIONS,
  FILE_PERMISSION_DEFINITIONS,
  type PluginCommandExecution,
} from "@yomni/contracts";
import type { PluginRuntime } from "@yomni/plugin-host";
import * as fs from "@yomni/plugin-sdk/workspace-fs";
import { remoteTransport } from "@yomni/plugin-sdk/workspace-transport";
import {
  basename,
  dirname,
  isAbsolute,
  isRemotePath,
  join,
  relative,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import { readDirectoryMetadata } from "./directory-metadata";
import { FileGrantStore } from "./file-grant-store";
import { FileAccessPolicy } from "./file-access-policy";
import {
  FilePreviewService,
  readFileChunk,
  MAX_FILE_CHUNK_BYTES,
} from "./file-preview-service";

/** Registers file commands; authorization and grant persistence have separate owners. */
export class FileCommandService {
  private readonly grants: FileGrantStore;
  private readonly policy: FileAccessPolicy;
  private readonly previews = new FilePreviewService();
  private readonly watches = new FileWatchService();
  private readonly transactions = new FileTransactions();
  private runtime: PluginRuntime | undefined;
  constructor(
    file: string,
    fingerprint: (owner: string) => string | undefined,
    private readonly importChatFile?: (
      path: string,
    ) => Promise<import("@yomni/contracts").Attachment>,
    additionalRoots?: (
      context: PluginCommandExecution["context"],
    ) => Promise<readonly string[]>,
    conversationRoots?: (context: PluginCommandExecution["context"], callers: readonly string[]) => Promise<readonly string[]>,
  ) {
    this.grants = new FileGrantStore(file, fingerprint);
    this.policy = new FileAccessPolicy(this.grants, additionalRoots, conversationRoots);
  }
  initialize() {
    return this.grants.initialize();
  }
  list(owner: string, projectId: string) {
    return this.grants.list(owner, projectId);
  }
  add(owner: string, projectId: string, path: string, write: boolean) {
    return this.grants.add(owner, projectId, path, write);
  }
  remove(owner: string, id: string) {
    return this.grants.remove(owner, id);
  }
  dispose() {
    this.previews.close();
    this.watches.close();
  }
  register(runtime: PluginRuntime): void {
    this.runtime = runtime;
    registerFileChatCommand(
      runtime,
      (path, execution) => this.policy.authorize(path, false, execution),
      this.importChatFile,
    );
    runtime.permissions.define("yomni.fs", FILE_PERMISSION_DEFINITIONS);
    runtime.commands.register(
      "yomni.files",
      [
        {
          id: "yomni.files.save-as",
          title: "Save file as",
          visibility: "public",
          readOnly: false,
          requiredPermissions: ["yomni.fs.read", "yomni.fs.write"],
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["path", "expectedVersion"],
            properties: {
              path: { type: "string", minLength: 1 },
              expectedVersion: {
                type: "string",
                minLength: 1,
              },
              content: { type: "string" },
            },
          },
          run: async (input, execution) =>
            (await import("./file-save-as")).saveFileAs(
              input as {
                path: string;
                expectedVersion: string;
                content?: string;
              },
              execution,
              AbortSignal.any([execution.context.signal, this.grants.signal]),
              () =>
                this.policy.authorize(
                  (input as { path: string }).path,
                  false,
                  execution,
                ),
            ),
        },
      ],
      new AbortController().signal,
      true,
    );
    runtime.commands.register(
      "yomni.fs",
      FILE_COMMAND_DEFINITIONS.map((definition) => ({
        ...definition,
        run: (input, execution) =>
          this.execute(
            definition.id === "yomni.fs.write" ? "yomni.fs.write" : "yomni.fs.read",
            input as Record<string, unknown>,
            execution,
          ),
      })),
      new AbortController().signal,
      true,
    );
  }
  private async execute(
    permission: "yomni.fs.read" | "yomni.fs.write",
    input: Record<string, unknown>,
    execution: PluginCommandExecution,
  ): Promise<unknown> {
    const signal = AbortSignal.any([
      execution.context.signal,
      this.grants.signal,
    ]);
    const check = () => signal.throwIfAborted();
    check();
    const write = permission === "yomni.fs.write";
    if (write && input.operation === "commit")
      return this.transactions.commit(input, signal, (path, write, cleanup) =>
        this.policy.authorize(
          path,
          write,
          cleanup
            ? {
                ...execution,
                context: {
                  ...execution.context,
                  signal: new AbortController().signal,
                },
              }
            : execution,
          true,
          true,
        ),
      );
    const path = await this.policy.authorize(
      String(input.path),
      write && input.operation !== "copyFile",
      execution,
      !["lstat", "readlink"].includes(String(input.operation)),
      ["watch", "snapshot"].includes(String(input.operation)),
    );
    const operation = String(input.operation ?? (write ? "save" : "read"));
    let result: unknown;
    if (!write) {
      if (operation === "snapshot") {
        result = await this.transactions.snapshot(
          path,
          signal,
          input.maxBytes === undefined ? undefined : Number(input.maxBytes),
        );
        await this.policy.authorize(
          String(input.path),
          false,
          execution,
          true,
          true,
        );
      } else if (operation === "treeRevision") {
        // No path list, file contents or reusable authorization is returned.
        // Unsupported transports must force a fresh read.
        if (isRemotePath(path) || !["win32", "darwin"].includes(process.platform)) return null;
        const info = await fs.stat(path);
        if (!info.isDirectory()) return null;
        const lifetime = AbortSignal.any([
          this.grants.signal,
          this.runtime!.executionSignal(execution.context),
          ...[...new Set(execution.callers ?? [])].map(owner => this.runtime!.lifetime(owner).signal),
        ]);
        // Directory identity is independent of whether this was a panel open or
        // a nested refresh command. Only an opaque revision is shared. Each
        // caller must pass path authorization above; no event paths are exposed.
        const key = JSON.stringify([execution.context.projectId, path, info.dev, info.ino]);
        const revision = await this.watches.treeRevision(key, path, signal, lifetime);
        lifetime.throwIfAborted();
        result = { path, revision };
      } else if (operation === "watch") {
        if (isRemotePath(path)) result = await pollFileChanges(signal);
        else {
          const lifetime = AbortSignal.any([
            this.grants.signal,
            this.runtime!.executionSignal(execution.context),
            ...[...new Set(execution.callers ?? [])].map(
              (owner) => this.runtime!.lifetime(owner).signal,
            ),
          ]);
          const key = JSON.stringify([
            execution.context.projectId,
            execution.callers,
            path,
          ]);
          const info = await fs.stat(path).catch((error) => {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            return undefined;
          });
          try {
            const batch = await this.watches.changes(
              key,
              path,
              info?.isDirectory() ?? false,
              input.cursor,
              signal,
              lifetime,
            );
            // Do not expose names reached through links outside the caller's grants.
            if (batch.paths.length > 64) {
              batch.paths = [];
              batch.reset = true;
            } else if (info?.isDirectory())
              batch.paths = (
                await Promise.all(
                  batch.paths.map(async (changed) => {
                    try {
                      const target = join(path, changed);
                      try {
                        await this.policy.authorize(target, false, execution);
                      } catch (error) {
                        if (
                          !["ENOENT", "ENOTDIR"].includes(
                            String((error as NodeJS.ErrnoException).code),
                          )
                        )
                          throw error;
                        await this.policy.authorize(
                          dirname(target),
                          false,
                          execution,
                        );
                      }
                      return changed;
                    } catch {
                      return null;
                    }
                  }),
                )
              ).filter((changed): changed is string => changed !== null);
            result = batch;
          } catch (error) {
            if (
              ![
                "ENOSPC",
                "ENOSYS",
                "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM",
                "EMFILE",
              ].includes(String((error as NodeJS.ErrnoException).code))
            )
              throw error;
            result = await pollFileChanges(signal);
          }
        }
        await this.policy.authorize(
          String(input.path),
          false,
          execution,
          true,
          true,
        );
      } else if (operation === "preview") {
        // UI command deadlines expire after settlement. Resources instead belong
        // to the callers' plugin/project scopes, and to the grant revision.
        const resourceSignal = AbortSignal.any([
          this.grants.signal,
          ...(this.runtime
            ? [this.runtime.executionSignal(execution.context)]
            : []),
          ...(this.runtime?.lifetime
            ? [...new Set(execution.callers ?? [])].map(
                (owner) => this.runtime!.lifetime(owner).signal,
              )
            : [execution.context.signal]),
        ]);
        const resourceExecution = {
          ...execution,
          context: { ...execution.context, signal: resourceSignal },
        };
        result = await this.previews.create(path, resourceSignal, () =>
          this.policy.authorize(path, false, resourceExecution),
        );
      } else if (operation === "readChunk")
        result = await readFileChunk(
          path,
          Number(input.offset ?? 0),
          Number(input.length ?? MAX_FILE_CHUNK_BYTES),
          signal,
          input.expectedVersion,
          input.expectedIdentity,
        );
      else if (operation === "directory")
        result = await readDirectoryMetadata(
          path,
          "",
          Number(input.offset ?? 0),
          check,
        );
      else if (operation === "realpath") result = path;
      else if (operation === "readlink") result = await fs.readlink(path);
      else if (operation === "stat" || operation === "lstat") {
        const info = await fs[operation](path);
        result = {
          size: info.size,
          mtimeMs: info.mtimeMs,
          mode: info.mode,
          dev: info.dev,
          ino: info.ino,
          nlink: info.nlink,
          ctimeMs: info.ctimeMs,
          file: info.isFile(),
          directory: info.isDirectory(),
          symlink: info.isSymbolicLink(),
        };
      } else if (operation === "list") {
        const entries = await fs.readdir(path, { withFileTypes: true });
        if (
          input.maxEntries !== undefined &&
          entries.length > Number(input.maxEntries)
        )
          throw new Error("Directory exceeds entry limit");
        result = entries.map((e) => ({
          name: e.name,
          file: e.isFile(),
          directory: e.isDirectory(),
          symlink: e.isSymbolicLink(),
          ...("size" in e ? { size: e.size } : {}),
        }));
      } else if (operation === "readVersion" && isRemotePath(path)) {
        const value = (await remoteTransport().file("readVersion", [
          path,
          input.maxBytes === undefined
            ? {}
            : { maxBytes: Number(input.maxBytes) },
        ])) as { content: Buffer | null; version: unknown };
        result = {
          content: value.content?.toString("base64") ?? null,
          version: value.version,
        };
      } else {
        const info = await fs.stat(path);
        if (!info.isFile()) throw new Error("Expected a regular file");
        if (input.maxBytes !== undefined && info.size > Number(input.maxBytes))
          throw new Error("File exceeds byte limit");
        const bytes = await fs.readFile(path);
        check();
        if (
          input.maxBytes !== undefined &&
          bytes.length > Number(input.maxBytes)
        )
          throw new Error("File exceeds byte limit");
        result = {
          content: bytes.toString(
            input.encoding === "base64" ? "base64" : "utf8",
          ),
          version: `${info.mtimeMs}:${info.size}`,
          path,
        };
      }
    } else if (operation === "save" || operation === "writeVersion") {
      if (typeof input.content !== "string") throw new Error("Invalid content");
      if (isRemotePath(path)) {
        if (!input.expectedVersion || typeof input.expectedVersion !== "object")
          throw new Error("Remote expected version required");
        result = await remoteTransport().file("writeVersion", [
          path,
          {
            content: input.content,
            expectedVersion: input.expectedVersion,
            signal,
            workspaceRoot: dirname(path),
          },
        ]);
      } else {
        const info = await fs.stat(path);
        if (input.expectedVersion !== `${info.mtimeMs}:${info.size}`)
          throw new Error("文件已被其他程序修改，请重新打开后再保存");
        const temporary = join(
          dirname(path),
          `.${basename(path)}.${randomUUID()}.tmp`,
        );
        try {
          check();
          await fs.writeFile(temporary, input.content, { mode: info.mode });
          check();
          await this.policy.authorize(path, true, execution);
          await fs.rename(temporary, path);
        } finally {
          await fs.unlink(temporary).catch(() => {});
        }
        const saved = await fs.stat(path);
        result = { version: `${saved.mtimeMs}:${saved.size}` };
      }
    } else if (operation === "create") {
      check();
      await fs.writeFile(path, "", { flag: "wx" });
      result = null;
    } else if (operation === "mkdir") {
      check();
      await fs.mkdir(path);
      result = null;
    } else if (operation === "copyFile") {
      if (typeof input.target !== "string")
        throw new Error("Copy target required");
      const target = await this.policy.authorize(input.target, true, execution);
      check();
      if (!(await fs.lstat(path)).isFile())
        throw new Error("Only regular files can be copied");
      await fs.copyFile(path, target, 1);
      result = null;
    } else if (operation === "rename") {
      if (typeof input.target !== "string")
        throw new Error("Rename target required");
      const target = await this.policy.authorize(input.target, true, execution);
      check();
      if (isRemotePath(path))
        await remoteTransport().file("renameExclusive", [path, target]);
      else await fs.rename(path, target);
      result = null;
    } else if (operation === "remove") {
      check();
      await fs.rm(path, {
        recursive: (await fs.lstat(path)).isDirectory(),
        force: false,
      });
      result = null;
    } else throw new Error("Unknown file operation");
    check();
    return result;
  }
}
