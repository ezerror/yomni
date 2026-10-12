import type { SFTPWrapper, Stats } from "ssh2";
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { readVersion, writeVersion } from "./remote-file-version";
import {
  isRemotePath,
  remotePath,
  workspaceUri,
} from "@modera/plugin-sdk/workspace-path";

const LIMIT = 32 * 1024 * 1024;
const codes: Record<number, string> = {
  2: "ENOENT",
  3: "EACCES",
  8: "ENOTSUP",
};
function unsupported(message: string): never {
  throw Object.assign(new Error(message), { code: "ENOTSUP" });
}
function stats(value: Stats) {
  // SFTP v3 does not expose inode, link count or change time. Never invent them.
  return Object.assign(value, {
    atimeMs: value.atime * 1000,
    mtimeMs: value.mtime * 1000,
    atime: new Date(value.atime * 1000),
    mtime: new Date(value.mtime * 1000),
  });
}

/** A connection-bound SFTP session. Timed out writes are never replayed. */
export class RemoteFiles {
  private closed = false;
  private handles = 0;
  private pending = new Set<(error: Error) => void>();
  constructor(
    private sftp: SFTPWrapper,
    readonly profileId: string,
    private home = "/",
    private onClosed: () => void = () => {},
  ) {
    sftp.once("close", () => this.close());
    sftp.once("error", (error: Error) => this.close(error));
  }
  close(
    error = new Error(
      "SSH filesystem disconnected; any pending write may have completed",
    ),
  ) {
    if (this.closed) return;
    this.closed = true;
    this.onClosed();
    for (const reject of this.pending) reject(error);
    this.pending.clear();
    this.sftp.end();
  }
  private request<T = any>(method: string, ...args: unknown[]): Promise<T> {
    if (this.closed)
      return Promise.reject(new Error("SSH filesystem disconnected"));
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: any, value?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.pending.delete(finish);
        if (error) {
          if (typeof error.code === "number")
            error.code = codes[error.code] ?? `SFTP_${error.code}`;
          reject(error);
        } else resolve(value as T);
      };
      const timer = setTimeout(
        () =>
          this.close(
            new Error(
              "SFTP operation timed out; any pending write may have completed",
            ),
          ),
        30_000,
      );
      this.pending.add(finish);
      try {
        (this.sftp as any)[method](...args, finish);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "Server does not support this extended request"
        )
          Object.assign(error, { code: "ENOTSUP" });
        finish(error);
      }
    });
  }
  private async handle(path: string, flags: any = "r", mode = 0o666) {
    if (this.handles >= 256)
      throw new Error("Remote file handle limit reached");
    this.handles++;
    let id: Buffer;
    try {
      id = await this.request<Buffer>("open", path, flags, { mode });
    } catch (error) {
      this.handles--;
      throw error;
    }
    if (this.closed) throw new Error("SSH filesystem disconnected");
    let position = 0,
      closed = false;
    const check = () => {
      if (closed)
        throw Object.assign(new Error("File handle closed"), { code: "EBADF" });
    };
    const read = async (
      buffer: Buffer,
      offset = 0,
      length = buffer.length - offset,
      at: number | null = null,
    ) => {
      check();
      if (
        !Number.isSafeInteger(length) ||
        length < 0 ||
        length > LIMIT ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(at ?? position) ||
        (at ?? position) < 0 ||
        offset + length > buffer.length
      )
        throw new RangeError("Invalid read size");
      const cursor = at ?? position;
      const bytesRead = length
        ? await this.request<number>("read", id, buffer, offset, length, cursor)
        : 0;
      if (at === null) position += bytesRead;
      return { bytesRead, buffer };
    };
    const write = async (
      data: Buffer | string,
      offsetOrPosition?: number | null,
      lengthOrEncoding?: number | BufferEncoding,
      at?: number | null,
    ) => {
      check();
      const string = typeof data === "string";
      const buffer = string
        ? Buffer.from(
            data,
            typeof lengthOrEncoding === "string" ? lengthOrEncoding : "utf8",
          )
        : Buffer.from(data);
      const offset = string ? 0 : (offsetOrPosition ?? 0);
      const length = string
        ? buffer.length
        : typeof lengthOrEncoding === "number"
          ? lengthOrEncoding
          : buffer.length - offset;
      const target = string ? offsetOrPosition : at;
      const cursor = target ?? position;
      if (
        !Number.isSafeInteger(length) ||
        length < 0 ||
        length > LIMIT ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(cursor) ||
        cursor < 0 ||
        offset + length > buffer.length
      )
        throw new RangeError("Invalid write size");
      for (let written = 0; written < length; written += 64 * 1024)
        await this.request(
          "write",
          id,
          buffer,
          offset + written,
          Math.min(64 * 1024, length - written),
          cursor + written,
        );
      if (target == null) position += length;
      return { bytesWritten: length, buffer: data };
    };
    return {
      stat: async () => {
        check();
        return stats(await this.request<Stats>("fstat", id));
      },
      close: async () => {
        if (closed) return;
        closed = true;
        this.handles--;
        await this.request("close", id);
      },
      sync: () => {
        check();
        return this.request("ext_openssh_fsync", id);
      },
      chmod: (mode: number) => {
        check();
        return this.request("fchmod", id, mode);
      },
      truncate: (size = 0) => {
        check();
        return this.request("fsetstat", id, { size });
      },
      read,
      write,
      readFile: async (options?: any) => {
        const parts: Buffer[] = [];
        let size = 0;
        while (true) {
          const chunk = Buffer.alloc(Math.min(64 * 1024, LIMIT + 1 - size));
          const result = await read(chunk);
          if (!result.bytesRead) break;
          size += result.bytesRead;
          if (size > LIMIT) throw new Error("Remote file exceeds 32 MiB limit");
          parts.push(chunk.subarray(0, result.bytesRead));
        }
        const bytes = Buffer.concat(parts);
        const encoding =
          typeof options === "string" ? options : options?.encoding;
        return encoding ? bytes.toString(encoding) : bytes;
      },
      writeFile: async (data: any, options?: any) => {
        const bytes =
          typeof data === "string"
            ? Buffer.from(
                data,
                typeof options === "string" ? options : options?.encoding,
              )
            : Buffer.from(data);
        await write(bytes);
      },
    };
  }
  path(uri: string): string {
    const target = remotePath(uri);
    if (target.profileId !== this.profileId)
      throw new Error("Cross-host file operation is unsupported");
    return target.path === "/~"
      ? this.home
      : target.path.startsWith("/~/")
        ? this.home + target.path.slice(2)
        : target.path;
  }
  async file(operation: string, args: any[]): Promise<any> {
    const pathCount = [
      "copyFile",
      "rename",
      "renameExclusive",
      "link",
    ].includes(operation)
      ? 2
      : 1;
    for (const arg of args.slice(0, pathCount).filter(isRemotePath))
      if (remotePath(arg).profileId !== this.profileId)
        throw new Error("Cross-host file operation is unsupported");
    if (
      ["copyFile", "rename", "renameExclusive", "link"].includes(operation) &&
      (!isRemotePath(args[0]) || !isRemotePath(args[1]))
    )
      throw new Error("Mixed local and remote file operation is unsupported");
    if (!isRemotePath(args[0])) throw new Error("Remote file path required");
    const mapped = args.map((arg, index) => {
      if (index >= pathCount || !isRemotePath(arg)) return arg;
      const path = remotePath(arg).path;
      return path === "/~"
        ? this.home
        : path.startsWith("/~/")
          ? this.home + path.slice(2)
          : path;
    });
    const [path, options] = mapped;
    switch (operation) {
      case "readVersion":
        return readVersion(this, args[0], args[1]?.maxBytes);
      case "writeVersion":
        return writeVersion(this, args[0], args[1]);
      case "stat":
      case "lstat":
        return stats(await this.request<Stats>(operation, path));
      case "access": {
        if (options && options !== 0)
          unsupported(
            "SFTP cannot verify effective read/write/execute permissions",
          );
        await this.request("stat", path);
        return;
      }
      case "realpath":
        return workspaceUri(
          this.profileId,
          await this.request<string>("realpath", path),
        );
      case "readlink":
        return this.request("readlink", path);
      case "chmod":
        return this.request("chmod", path, options);
      case "unlink":
      case "rmdir":
        return this.request(operation, path);
      case "rename":
        return this.request("ext_openssh_rename", path, options);
      case "renameExclusive":
        return this.request("rename", path, options);
      case "link":
        return this.request("ext_openssh_hardlink", path, options);
      case "open":
        return this.handle(path, options, mapped[2]);
      case "readFile": {
        const handle = await this.handle(
          path,
          typeof options === "object" ? (options?.flag ?? "r") : "r",
        );
        try {
          return await handle.readFile(options);
        } finally {
          await handle.close();
        }
      }
      case "writeFile":
      case "appendFile": {
        const settings = mapped[2];
        const bytes =
          typeof options === "string"
            ? Buffer.from(
                options,
                typeof settings === "string" ? settings : settings?.encoding,
              )
            : Buffer.from(options);
        if (bytes.length > LIMIT)
          throw new Error("Remote file exceeds 32 MiB limit");
        const handle = await this.handle(
          path,
          settings?.flag ?? (operation === "appendFile" ? "a" : "w"),
          settings?.mode,
        );
        try {
          await handle.writeFile(bytes);
        } finally {
          await handle.close();
        }
        return;
      }
      case "readdir":
      case "opendir": {
        const entries = await this.request<any[]>("readdir", path);
        const typed = entries
          .filter((entry) => ![".", ".."].includes(entry.filename))
          .map((entry) =>
            Object.assign(entry.attrs, {
              name: entry.filename,
              parentPath: args[0],
            }),
          );
        if (operation === "opendir")
          return {
            async *[Symbol.asyncIterator]() {
              yield* typed;
            },
            async close() {},
          };
        return options?.withFileTypes
          ? typed
          : typed.map((entry) =>
              options === "buffer" || options?.encoding === "buffer"
                ? Buffer.from(entry.name)
                : entry.name,
            );
      }
      case "mkdir": {
        if (!options?.recursive) {
          await this.request("mkdir", path, {
            mode:
              typeof options === "number" ? options : (options?.mode ?? 0o777),
          });
          return;
        }
        let created: string | undefined;
        for (const segment of path
          .split("/")
          .filter(Boolean)
          .reduce(
            (list: string[], part: string) => [
              ...list,
              posix.join(list.at(-1) ?? "/", part),
            ],
            [],
          )) {
          try {
            const info = await this.request<Stats>("stat", segment);
            if (!info.isDirectory())
              throw Object.assign(new Error("Expected directory"), {
                code: "ENOTDIR",
              });
          } catch (error) {
            if ((error as any).code !== "ENOENT") throw error;
            await this.request("mkdir", segment, {
              mode: options?.mode ?? 0o777,
            });
            created ??= segment;
          }
        }
        return created;
      }
      case "mkdtemp": {
        const target = path + randomUUID();
        await this.request("mkdir", target, { mode: 0o700 });
        return workspaceUri(this.profileId, target);
      }
      case "rm": {
        let info: Stats;
        try {
          info = await this.request<Stats>("lstat", path);
        } catch (error) {
          if (options?.force && (error as any).code === "ENOENT") return;
          throw error;
        }
        if (info.isDirectory()) {
          if (!options?.recursive)
            throw Object.assign(
              new Error("Cannot remove directory without recursive option"),
              { code: "EISDIR" },
            );
          const entries = await this.request<any[]>("readdir", path);
          for (const entry of entries)
            if (![".", ".."].includes(entry.filename))
              await this.file("rm", [
                workspaceUri(this.profileId, posix.join(path, entry.filename)),
                options,
              ]);
          await this.request("rmdir", path);
        } else await this.request("unlink", path);
        return;
      }
      case "copyFile": {
        if (mapped[2] && mapped[2] !== 1)
          unsupported("Unsupported SFTP copy flags");
        const source = await this.request<Stats>("stat", path);
        const bytes = await this.file("readFile", [args[0]]);
        await this.file("writeFile", [
          args[1],
          bytes,
          { flag: mapped[2] === 1 ? "wx" : "w", mode: source.mode & 0o777 },
        ]);
        return;
      }
      default:
        unsupported(`Unsupported SFTP file operation: ${operation}`);
    }
  }
}
