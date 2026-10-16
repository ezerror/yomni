import { randomUUID } from "node:crypto";
import {
  FILE_COMMAND_DEFINITIONS,
  FILE_PERMISSION_DEFINITIONS,
  type PluginCommandExecution,
} from "@modera/contracts";
import type { PluginRuntime } from "@modera/plugin-host";
import * as fs from "@modera/plugin-sdk/workspace-fs";
import { remoteTransport } from "@modera/plugin-sdk/workspace-transport";
import {
  basename,
  dirname,
  isAbsolute,
  isRemotePath,
  join,
  relative,
  resolve,
} from "@modera/plugin-sdk/workspace-path";
import { readDirectoryMetadata } from "./directory-metadata";
import { FileGrantStore } from "./file-grant-store";
import { FileAccessPolicy } from "./file-access-policy";

/** Registers file commands; authorization and grant persistence have separate owners. */
export class FileCommandService {
  private readonly grants: FileGrantStore;
  private readonly policy: FileAccessPolicy;
  constructor(
    file: string,
    fingerprint: (owner: string) => string | undefined,
  ) {
    this.grants = new FileGrantStore(file, fingerprint);
    this.policy = new FileAccessPolicy(this.grants);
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
  register(runtime: PluginRuntime): void {
    runtime.permissions.define("fs", FILE_PERMISSION_DEFINITIONS);
    runtime.commands.register(
      "fs",
      FILE_COMMAND_DEFINITIONS.map((definition) => ({
        ...definition,
        run: (input, execution) =>
          this.execute(
            definition.id as "fs.read" | "fs.write",
            input as Record<string, unknown>,
            execution,
          ),
      })),
      new AbortController().signal,
      true,
    );
  }
  private async execute(
    permission: "fs.read" | "fs.write",
    input: Record<string, unknown>,
    execution: PluginCommandExecution,
  ): Promise<unknown> {
    const signal = AbortSignal.any([
      execution.context.signal,
      this.grants.signal,
    ]);
    const check = () => signal.throwIfAborted();
    check();
    const write = permission === "fs.write";
    const path = await this.policy.authorize(
      String(input.path),
      write,
      execution,
      !["lstat", "readlink"].includes(String(input.operation)),
    );
    const operation = String(input.operation ?? (write ? "save" : "read"));
    let result: unknown;
    if (!write) {
      if (operation === "directory")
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
          file: info.isFile(),
          directory: info.isDirectory(),
          symlink: info.isSymbolicLink(),
        };
      } else if (operation === "list") {
        const entries = await fs.readdir(path, { withFileTypes: true });
        if (entries.length > 10000)
          throw new Error("Directory exceeds 10000 entries");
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
          { maxBytes: 2 * 1024 * 1024 },
        ])) as { content: Buffer | null; version: unknown };
        result = {
          content: value.content?.toString("base64") ?? null,
          version: value.version,
        };
      } else {
        const info = await fs.stat(path);
        if (!info.isFile() || info.size > 25 * 1024 * 1024)
          throw new Error("File exceeds 25 MiB or is not a file");
        const bytes = await fs.readFile(path);
        check();
        if (bytes.length > 25 * 1024 * 1024)
          throw new Error("File exceeds 25 MiB");
        if (input.encoding !== "base64" && bytes.length > 2 * 1024 * 1024)
          throw new Error("Text file exceeds 2 MiB");
        result = {
          content: bytes.toString(
            input.encoding === "base64" ? "base64" : "utf8",
          ),
          version: `${info.mtimeMs}:${info.size}`,
          path,
        };
      }
    } else if (operation === "save" || operation === "writeVersion") {
      if (
        typeof input.content !== "string" ||
        Buffer.byteLength(input.content) > 2 * 1024 * 1024
      )
        throw new Error("Invalid content or exceeds 2 MiB");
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
