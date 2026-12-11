import { generateKeyPairSync } from "node:crypto";
import { connect } from "node:net";
import { Server, type Connection, type SFTPStream } from "ssh2";

const hostKey = generateKeyPairSync("rsa", {
  modulusLength: 2048,
}).privateKey.export({ type: "pkcs1", format: "pem" });
/** A local SSH/SFTP server exercises the real wire protocol without external infrastructure. */
export async function sshServer(webPort?: number) {
  const files = new Map<string, Buffer>([
    ["/workspace/report.txt", Buffer.from("original")],
  ]);
  const clients = new Set<Connection>(),
    commands: string[] = [];
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    clients.add(client);
    client.once("close", () => clients.delete(client));
    client.on("authentication", (context) => {
      if (
        context.method === "password" &&
        context.username === "developer" &&
        context.password === "test"
      )
        context.accept();
      else context.reject();
    });
    client.on("tcpip", (accept, reject, target) => {
      if (webPort === undefined || target.destIP !== "localhost" || target.destPort !== webPort)
        return reject();
      const socket = connect(webPort, "127.0.0.1");
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.off("error", reject);
        const channel = accept();
        channel.on("error", () => socket.destroy());
        channel.once("close", () => socket.destroy());
        socket.on("error", () => channel.close());
        socket.pipe(channel).pipe(socket);
      });
    });
    client.on("ready", () =>
      client.on("session", (accept) => {
        const session = accept();
        let terminal = false;
        session.on("exec", (accept, _reject, input) => {
          commands.push(input.command);
          const stream = accept();
          if (terminal) return;
          stream.exit(0);
          stream.end("remote-output\n");
        });
        session.on("pty", (accept) => {
          terminal = true;
          accept?.();
        });
        session.on("shell", (accept) => {
          const stream = accept();
          setTimeout(() => stream.write("remote-shell\n"), 10);
          stream.on("data", (data) => stream.write(data));
        });
        session.on("sftp", (accept) => {
          const sftp = accept() as SFTPStream;
          let sequence = 0;
          const handles = new Map<
            number,
            { path: string; directory?: boolean; listed?: boolean }
          >();
          const handle = (id: number) => {
            const key = Buffer.alloc(4);
            key.writeUInt32BE(id);
            return key;
          };
          const exists = (path: string) =>
            files.has(path) ||
            path === "/workspace" ||
            path === "/" ||
            [...files.keys()].some((file) => file.startsWith(path + "/"));
          const stats = (path: string) => ({
            mode: !files.has(path) && exists(path) ? 0o040755 : 0o100644,
            uid: 0,
            gid: 0,
            size: files.get(path)?.length ?? 0,
            atime: 1,
            mtime: 1,
          });
          sftp.on("REALPATH", (request, path) => {
            const value = path === "." ? "/workspace" : path;
            sftp.name(request, [
              { filename: value, longname: value, attrs: stats(value) },
            ]);
          });
          for (const event of ["STAT", "LSTAT"] as const)
            sftp.on(event, (request, path) => {
              if (exists(path)) sftp.attrs(request, stats(path));
              else sftp.status(request, 2);
            });
          sftp.on("OPEN", (request, path, flags) => {
            if (!files.has(path) && !(flags & 8)) {
              sftp.status(request, 2);
              return;
            }
            if (!files.has(path) || flags & 16)
              files.set(path, Buffer.alloc(0));
            const key = ++sequence;
            handles.set(key, { path });
            sftp.handle(request, handle(key));
          });
          sftp.on("FSTAT", (request, value) => {
            const entry = handles.get(value.readUInt32BE());
            if (entry) sftp.attrs(request, stats(entry.path));
            else sftp.status(request, 4);
          });
          sftp.on("READ", (request, value, offset, length) => {
            const entry = handles.get(value.readUInt32BE()),
              data = entry && files.get(entry.path);
            if (!data) {
              sftp.status(request, 4);
              return;
            }
            if (offset >= data.length) sftp.status(request, 1);
            else sftp.data(request, data.subarray(offset, offset + length));
          });
          sftp.on("WRITE", (request, value, offset, data) => {
            const entry = handles.get(value.readUInt32BE());
            if (!entry) {
              sftp.status(request, 4);
              return;
            }
            const previous = files.get(entry.path) ?? Buffer.alloc(0),
              next = Buffer.alloc(
                Math.max(previous.length, offset + data.length),
              );
            previous.copy(next);
            data.copy(next, offset);
            files.set(entry.path, next);
            sftp.status(request, 0);
          });
          sftp.on("CLOSE", (request, value) => {
            handles.delete(value.readUInt32BE());
            sftp.status(request, 0);
          });
          sftp.on("OPENDIR", (request, path) => {
            const key = ++sequence;
            handles.set(key, { path, directory: true });
            sftp.handle(request, handle(key));
          });
          sftp.on("READDIR", (request, value) => {
            const entry = handles.get(value.readUInt32BE());
            if (!entry || entry.listed) {
              sftp.status(request, 1);
              return;
            }
            entry.listed = true;
            const children = new Set(
              [...files.keys()]
                .filter((path) => path.startsWith(entry.path + "/"))
                .map(
                  (path) => path.slice(entry.path.length + 1).split("/")[0]!,
                ),
            );
            const names = [...children].map((name) => ({
              filename: name,
              longname: entry.path + "/" + name,
              attrs: stats(entry.path + "/" + name),
            }));
            if (names.length) sftp.name(request, names);
            else sftp.status(request, 1);
          });
        });
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
    files,
    commands,
    close: async () => {
      for (const client of clients) client.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
