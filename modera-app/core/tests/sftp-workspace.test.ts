import { EventEmitter } from "node:events";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Server, type SFTPWrapper } from "ssh2";
import { describe, it, expect, vi } from "vitest";
import { RemoteFiles } from "../apps/desktop/src/main/ssh/remote-files";
import { SshService } from "../apps/desktop/src/main/ssh/ssh-service";
import { workspaceUri } from "../packages/plugin-sdk/src/workspace-path";
import { spawnCli } from "../apps/desktop/src/main/connections/transport/launch";

function session(methods: Record<string, any> = {}) {
  const sftp = Object.assign(new EventEmitter(), { end: vi.fn(), ...methods });
  return {
    sftp,
    files: new RemoteFiles(
      sftp as unknown as SFTPWrapper,
      "test",
      "/home/test",
    ),
  };
}
const uri = (path: string) => workspaceUri("test", path);

describe("SFTP workspace", () => {
  it("reads over an encrypted SFTP-only server without executing a remote program", async () => {
    const key = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    }).privateKey;
    const root = await mkdtemp(join(tmpdir(), "modera-sftp-"));
    let executions = 0;
    const contents = new Map<string, Buffer>([
      ["/home/test/中文 ' file.txt", Buffer.from("SFTP 中文")],
    ]);
    const clients = new Set<any>();
    const server = new Server({ hostKeys: [key] }, (client) => {
      clients.add(client);
      client.on("error", () => {});
      client.on("authentication", (context) => context.accept());
      client.on("ready", () =>
        client.on("session", (accept) => {
          const channel = accept();
          channel.on("exec", (_accept, reject) => {
            executions++;
            reject();
          });
          channel.on("sftp", (accept) => {
            const sftp = accept();
            const attributes = (path: string) => ({
              mode: 0o100644,
              uid: 0,
              gid: 0,
              size: contents.get(path)!.length,
              atime: 0,
              mtime: 0,
            });
            for (const operation of ["STAT", "LSTAT"] as const)
              sftp.on(operation, (id: number, path: string) =>
                contents.has(path)
                  ? sftp.attrs(id, attributes(path))
                  : sftp.status(id, 2),
              );
            sftp.on("FSETSTAT", (id: number) => sftp.status(id, 0));
            sftp.on("REMOVE", (id: number, path: string) => {
              contents.delete(path);
              sftp.status(id, 0);
            });
            sftp.on("REALPATH", (id: number) =>
              sftp.name(id, [
                {
                  filename: "/home/test",
                  longname: "",
                  attrs: {
                    mode: 0o40755,
                    uid: 0,
                    gid: 0,
                    size: 0,
                    atime: 0,
                    mtime: 0,
                  },
                },
              ]),
            );
            sftp.on("OPEN", (id: number, path: string, flags: number) => {
              if (!contents.has(path) && !(flags & 8)) {
                sftp.status(id, 2);
                return;
              }
              if ((flags & 8 && !contents.has(path)) || flags & 16)
                contents.set(path, Buffer.alloc(0));
              sftp.handle(id, Buffer.from(path));
            });
            sftp.on(
              "READ",
              (id: number, handle: Buffer, offset: number, length: number) => {
                const data = contents.get(handle.toString())!;
                offset >= data.length
                  ? sftp.status(id, 1)
                  : sftp.data(id, data.subarray(offset, offset + length));
              },
            );
            sftp.on(
              "WRITE",
              (id: number, handle: Buffer, offset: number, data: Buffer) => {
                const previous = contents.get(handle.toString())!;
                const bytes = Buffer.alloc(
                  Math.max(previous.length, offset + data.length),
                );
                previous.copy(bytes);
                data.copy(bytes, offset);
                contents.set(handle.toString(), bytes);
                sftp.status(id, 0);
              },
            );
            sftp.on("CLOSE", (id: number) => sftp.status(id, 0));
          });
        }),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const service = new SshService(
      join(root, "ssh.json"),
      { encrypt: (value) => value, decrypt: (value) => value },
      async () => true,
    );
    try {
      await service.initialize();
      const profile = await service.save({
        name: "SFTP-only",
        host: "127.0.0.1",
        port: (server.address() as any).port,
        username: "test",
        authMethod: "password",
        secret: "test-password",
      });
      const path = workspaceUri(profile.id, "/~/中文 ' file.txt");
      expect(await service.file("readFile", [path, "utf8"])).toBe("SFTP 中文");
      await expect(
        service.file("readFile", [workspaceUri(profile.id, "/missing")]),
      ).rejects.toMatchObject({ code: "ENOENT" });
      const binary = workspaceUri(profile.id, "/binary");
      await service.file("writeFile", [binary, Buffer.from([0, 255, 1])]);
      expect(await service.file("readFile", [binary])).toEqual(
        Buffer.from([0, 255, 1]),
      );
      await service.file("writeFile", [binary, Buffer.alloc(0)]);
      expect(await service.file("readFile", [binary])).toEqual(Buffer.alloc(0));
      const version = (await service.file("readVersion", [binary])) as any;
      expect(version.version.exists).toBe(true);
      const created = workspaceUri(profile.id, "/versioned-new");
      const saved = (await service.file("writeVersion", [
        created,
        {
          content: "versioned",
          expectedVersion: { exists: false },
        },
      ])) as any;
      expect(saved.guarantee).toBe("exclusive_create");
      expect(saved.durability.fsynced).toBe(false);
      expect(await service.file("readFile", [created, "utf8"])).toBe(
        "versioned",
      );
      await expect(
        service.file("writeVersion", [
          created,
          {
            content: "replacement",
            expectedVersion: saved.version,
          },
        ]),
      ).rejects.toMatchObject({ code: "SSH_FILE_WRITE_FAILED" });
      expect(await service.file("readFile", [created, "utf8"])).toBe(
        "versioned",
      );
      await expect(
        service.file("rename", [binary, workspaceUri(profile.id, "/target")]),
      ).rejects.toMatchObject({ code: "ENOTSUP" });
      service.disconnect(profile.id);
      await expect(
        service.file("readFile", [path, "utf8"]),
      ).rejects.toMatchObject({ code: "SSH_DISCONNECTED" });
      await service.connect(profile.id);
      expect(await service.file("readFile", [path, "utf8"])).toBe("SFTP 中文");
      expect(executions).toBe(0);
    } finally {
      service.dispose();
      for (const client of clients) client.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }, 15000);
  it("does not invent identity metadata absent in SFTP attributes", async () => {
    const { files } = session({
      stat: (_path: string, done: Function) =>
        done(undefined, { size: 3, mtime: 10, atime: 9, mode: 0o100644 }),
    });
    const info = await files.file("stat", [uri("/a")]);
    expect(info.mtimeMs).toBe(10000);
    for (const field of ["ino", "dev", "nlink", "ctimeMs"])
      expect(info[field]).toBeUndefined();
    files.close();
  });
  it("treats SSH URLs in file contents as data and validates encoding before opening", async () => {
    const open = vi.fn(
      (_path: string, _flags: string, _attrs: object, done: Function) =>
        done(undefined, Buffer.from("id")),
    );
    const write = vi.fn(
      (
        _id: Buffer,
        _bytes: Buffer,
        _offset: number,
        _length: number,
        _position: number,
        done: Function,
      ) => done(),
    );
    const { files } = session({
      open,
      write,
      close: (_id: Buffer, done: Function) => done(),
    });
    await files.file("writeFile", [uri("/a"), "ssh://other/a"]);
    expect(write.mock.calls[0]![1].toString()).toBe("ssh://other/a");
    open.mockClear();
    await expect(
      files.file("writeFile", [uri("/a"), "text", { encoding: "invalid" }]),
    ).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
    files.close();
  });
  it("keeps sequential handle offsets and copies read data into the caller buffer", async () => {
    const positions: number[] = [];
    const { files } = session({
      open: (_path: string, _flags: string, _attrs: object, done: Function) =>
        done(undefined, Buffer.from("id")),
      read: (
        _handle: Buffer,
        buffer: Buffer,
        offset: number,
        length: number,
        position: number,
        done: Function,
      ) => {
        positions.push(position);
        Buffer.from("abc").copy(buffer, offset, position, position + length);
        done(undefined, Math.min(length, 3 - position));
      },
      close: (_handle: Buffer, done: Function) => done(),
    });
    const handle = await files.file("open", [uri("/a"), "r"]);
    const buffer = Buffer.alloc(4);
    await handle.read(buffer, 1, 2);
    await handle.read(buffer, 3, 1);
    expect(buffer.subarray(1).toString()).toBe("abc");
    expect(positions).toEqual([0, 2]);
    await handle.read(buffer, 0, 0);
    expect(positions).toHaveLength(2);
    await handle.close();
    await expect(handle.read(buffer)).rejects.toMatchObject({ code: "EBADF" });
    files.close();
  });
  it("requires server extensions for atomic rename and durable flush", async () => {
    const fail = () => {
      throw Object.assign(new Error("Server lacks OpenSSH extension"), {
        code: "ENOTSUP",
      });
    };
    const { files } = session({
      ext_openssh_rename: fail,
      ext_openssh_fsync: fail,
      open: (_path: string, _flags: string, _attrs: object, done: Function) =>
        done(undefined, Buffer.from("id")),
      close: (_id: Buffer, done: Function) => done(),
    });
    await expect(
      files.file("rename", [uri("/a"), uri("/b")]),
    ).rejects.toMatchObject({ code: "ENOTSUP" });
    const handle = await files.file("open", [uri("/a"), "r"]);
    await expect(handle.sync()).rejects.toMatchObject({ code: "ENOTSUP" });
    await handle.close();
    files.close();
  });
  it("rejects mixed paths and cross-host writes before sending requests", async () => {
    const rename = vi.fn();
    const { files } = session({ ext_openssh_rename: rename });
    await expect(files.file("rename", [uri("/a"), "C:/local"])).rejects.toThrow(
      "Mixed local",
    );
    await expect(
      files.file("rename", [uri("/a"), workspaceUri("other", "/b")]),
    ).rejects.toThrow("Cross-host");
    expect(rename).not.toHaveBeenCalled();
    files.close();
  });
  it("rejects pending writes on disconnect without replaying them", async () => {
    const write = vi.fn();
    const { sftp, files } = session({
      open: (_path: string, _flags: string, _attrs: object, done: Function) =>
        done(undefined, Buffer.from("id")),
      write,
    });
    const handle = await files.file("open", [uri("/a"), "w"]);
    const result = handle.writeFile("data");
    const rejection = expect(result).rejects.toThrow("may have completed");
    sftp.emit("close");
    await rejection;
    expect(write).toHaveBeenCalledTimes(1);
    await expect(files.file("stat", [uri("/a")])).rejects.toThrow(
      "disconnected",
    );
  });
  it("does not launch an AI CLI on an SSH workspace", () => {
    expect(() => spawnCli("codex", [], { cwd: uri("/project") })).toThrow(
      "API 模型",
    );
  });
  it("parses real path metadata separately from SFTP handles and preserves subsecond times", async () => {
    const service = new SshService(
      "unused",
      { encrypt: (value) => value, decrypt: (value) => value },
      async () => true,
    );
    const commands: string[] = [];
    const outputs = [
      "1|7|1|3|1791800000|1791800001|2026-10-12 08:53:20.123456789 +0000|2026-10-12 08:53:21.456789000 +0000",
      "1|7|1|3|1791800000|1791800001|1791800000|1791800001",
      "1|9007199254740993|1|3|1|1|1|1",
    ];
    vi.spyOn(service as any, "channel").mockImplementation(
      async (...args: any[]) => {
        commands.push(args[1]);
        const channel = Object.assign(new EventEmitter(), { close() {} });
        setTimeout(() => {
          channel.emit("data", Buffer.from(outputs.shift()!));
          channel.emit("close", 0);
        }, 0);
        return channel;
      },
    );
    const identity = await (service as any).identity(
      "test",
      "/中文 ' name",
      true,
    );
    expect(identity).toMatchObject({
      dev: 1,
      ino: 7,
      nlink: 1,
      size: 3,
      mtimeMs: Date.parse("2026-10-12T08:53:20.123Z"),
      ctimeMs: Date.parse("2026-10-12T08:53:21.456Z"),
    });
    expect(commands[0]).toContain("stat -L -c");
    expect(commands[0]).toContain("'\\''");
    expect(await (service as any).identity("test", "/a", false)).toMatchObject({
      mtimeMs: 1791800000000,
      ctimeMs: 1791800001000,
    });
    await expect(
      (service as any).identity("test", "/a", false),
    ).rejects.toMatchObject({ code: "ENOTSUP" });
  });
  it("only requests SSH identity for transaction queries, not ordinary file stats", async () => {
    const service = new SshService(
      "unused",
      { encrypt: (value) => value, decrypt: (value) => value },
      async () => true,
    );
    const file = vi.fn(async (_operation: string, _args: unknown[]) => ({
      size: 3,
      mtimeMs: 1000,
    }));
    vi.spyOn(service as any, "files").mockResolvedValue({
      file,
      path: () => "/a",
    });
    const identity = vi.spyOn(service as any, "identity").mockResolvedValue({
      dev: 1,
      ino: 7,
      nlink: 1,
      size: 3,
      mtimeMs: 1000,
      ctimeMs: 1000,
    });
    await service.file("stat", [uri("/a")]);
    await service.file("lstat", [uri("/a")]);
    expect(identity).not.toHaveBeenCalled();
    expect(await service.file("statIdentity", [uri("/a")])).toMatchObject({
      ino: 7,
    });
    expect(identity).toHaveBeenCalledWith("test", "/a", true);
    expect(file.mock.calls.at(-1)).toEqual(["stat", [uri("/a")]]);
  });
});
