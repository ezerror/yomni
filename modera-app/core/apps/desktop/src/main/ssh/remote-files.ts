import type { ClientChannel } from "ssh2";
import {
  isRemotePath,
  remotePath,
  workspaceUri,
} from "@modera/plugin-sdk/workspace-path";

function encode(value: unknown): unknown {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array)
    return { $buffer: Buffer.from(value).toString("base64") };
  if (Array.isArray(value)) return value.map(encode);
  return value;
}
function decode(value: any): any {
  if (value?.$buffer !== undefined) return Buffer.from(value.$buffer, "base64");
  if (value?.$stat) {
    const info = value.$stat;
    for (const name of [
      "isFile",
      "isDirectory",
      "isSymbolicLink",
      "isBlockDevice",
      "isCharacterDevice",
      "isFIFO",
      "isSocket",
    ]) {
      const result = info[name];
      info[name] = () => result;
    }
    for (const name of ["atime", "mtime", "ctime", "birthtime"])
      if (info[name]) info[name] = new Date(info[name]);
    return info;
  }
  if (Array.isArray(value)) return value.map(decode);
  return value;
}

/** Responses are bound to the connection generation; interrupted writes are never retried. */
export class RemoteFiles {
  private next = 1;
  private pending = new Map<
    number,
    {
      resolve(value: any): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private closed = false;
  private buffer = "";
  constructor(
    private channel: ClientChannel,
    readonly profileId: string,
    private home = "/",
    private onClosed: () => void = () => {},
  ) {
    channel.setEncoding("utf8");
    channel.on("data", (chunk: string) => {
      this.buffer += chunk;
      if (this.buffer.length > 48 * 1024 * 1024) {
        this.close(new Error("Remote file response exceeds limit"));
        return;
      }
      let end: number;
      while ((end = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        try {
          const response = JSON.parse(line);
          const request = this.pending.get(response.id);
          if (!request) continue;
          clearTimeout(request.timer);
          this.pending.delete(response.id);
          if (response.error)
            request.reject(
              Object.assign(new Error(response.error.message), {
                code: response.error.code,
              }),
            );
          else request.resolve(decode(response.value));
        } catch {
          this.close(new Error("Invalid remote file response"));
          return;
        }
      }
    });
    channel.once("close", () =>
      this.close(
        new Error(
          "SSH connection closed; any pending write may have completed",
        ),
      ),
    );
    channel.once("error", (error: Error) => this.close(error));
  }
  close(error = new Error("Remote filesystem closed")) {
    if (this.closed) return;
    this.closed = true;
    this.onClosed();
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
    this.channel.close();
  }
  call(operation: string, args: unknown[]): Promise<any> {
    if (this.closed)
      return Promise.reject(new Error("SSH filesystem disconnected"));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            "Remote file operation timed out; any write may have completed",
          ),
        );
      }, 30_000);
      this.pending.set(id, { resolve, reject, timer });
      const request = JSON.stringify({ id, operation, args: args.map(encode) });
      if (request.length > 48 * 1024 * 1024) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("Remote file request exceeds limit"));
        return;
      }
      this.channel.write(request + "\n");
    });
  }
  async file(operation: string, args: unknown[]): Promise<unknown> {
    for (const arg of args.filter(isRemotePath))
      if (remotePath(arg).profileId !== this.profileId)
        throw new Error("Cross-host file operation is unsupported");
    if (
      ["copyFile", "rename", "link"].includes(operation) &&
      (!isRemotePath(args[0]) || !isRemotePath(args[1]))
    )
      throw new Error("Mixed local and remote file operation is unsupported");
    const mapped = args.map((arg) => {
      if (!isRemotePath(arg)) return arg;
      const path = remotePath(arg).path;
      return path === "/~"
        ? this.home
        : path.startsWith("/~/")
          ? this.home + path.slice(2)
          : path;
    });
    if (operation === "opendir") {
      const entries = await this.call("readdir", [
        mapped[0],
        { withFileTypes: true },
      ]);
      return {
        async *[Symbol.asyncIterator]() {
          yield* entries;
        },
        async close() {},
      };
    }
    const result = await this.call(operation, mapped);
    if (operation === "realpath" || operation === "mkdtemp")
      return workspaceUri(this.profileId, result);
    if (operation !== "open") return result;
    const id = result.$handle;
    const call = (method: string, ...values: unknown[]) =>
      this.call(`handle:${method}`, [id, ...values]);
    return {
      stat: () => call("stat"),
      close: () => call("close"),
      sync: () => call("sync"),
      chmod: (mode: number) => call("chmod", mode),
      truncate: (size: number) => call("truncate", size),
      readFile: (options?: unknown) => call("readFile", options),
      writeFile: (data: unknown, options?: unknown) =>
        call("writeFile", data, options),
      write: (...values: unknown[]) => call("write", ...values),
      read: async (
        buffer: Buffer,
        offset = 0,
        length = buffer.length - offset,
        position: number | null = null,
      ) => {
        const bytes: Buffer = await call("read", length, position);
        bytes.copy(buffer, offset);
        return { bytesRead: bytes.length, buffer };
      },
    };
  }
}
