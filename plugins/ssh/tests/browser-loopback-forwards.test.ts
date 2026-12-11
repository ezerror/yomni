import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server, type Connection } from "ssh2";
import { expect, it } from "vitest";
import { workspaceUri } from "@yomni/plugin-sdk/workspace-path";
import { SshService } from "../src/ssh-service";

it("forwards through the PTY connection, reuses a target, and tears down listeners and streams", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-ssh-browser-"));
  const key = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;
  const service = new SshService(
    join(directory, "ssh.json"),
    { encrypt: (value) => value, decrypt: (value) => value },
    async () => true,
  );
  const peers = new Set<Connection>();
  const active = new Map<string, Connection>();
  const servers: Server[] = [];
  const endpoints: ReturnType<typeof httpServer>[] = [];
  const dials: { source: string; host: string; port: number }[] = [];
  const longConnectionClosed = Promise.withResolvers<void>();
  const listen = async (server: Server | ReturnType<typeof httpServer>) => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return (server.address() as AddressInfo).port;
  };
  const endpoint = async (body: string) => {
    const server = httpServer((req, res) => {
      if (req.url === "/events") {
        res.on("close", () => longConnectionClosed.resolve());
        res.setHeader("Content-Type", "text/event-stream");
        res.write(body);
        return;
      }
      res.end(body + " " + req.url);
    });
    endpoints.push(server);
    return listen(server);
  };
  try {
    const workspacePort = await endpoint("local");
    const setup = async (source: string) => {
      const backend = await endpoint(source);
      const server = new Server({ hostKeys: [key] }, (peer) => {
        peers.add(peer);
        peer.once("ready", () => active.set(source, peer));
        peer.once("close", () => peers.delete(peer));
        peer.on("error", () => {});
        peer.on("authentication", (auth) => auth.accept());
        peer.on("session", (accept) => {
          const session = accept();
          session.on("pty", (acceptPty) => acceptPty());
          session.on("exec", (acceptExec) => acceptExec().on("error", () => {}));
        });
        peer.on("tcpip", (accept, reject, info) => {
          dials.push({ source, host: info.destIP, port: info.destPort });
          if (info.destPort !== workspacePort) return reject();
          const socket = connect(backend, "127.0.0.1");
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
      });
      servers.push(server);
      const id = await service.save({
        name: source,
        host: "127.0.0.1",
        port: await listen(server),
        username: "fixture",
        authMethod: "password",
        secret: "fixture",
      });
      return { id: id.id, uri: workspaceUri(id.id, "/project") };
    };
    await service.initialize();
    const a = await setup("first");
    const b = await setup("second");
    const first = await service.pty(a.uri, 80, 24);
    const second = await service.pty(b.uri, 80, 24);
    const signal = new AbortController().signal;
    const target = { host: "localhost", port: workspacePort };
    const [aPort, reused, bPort] = await Promise.all([
      first.forwardLoopback!(target, signal),
      first.forwardLoopback!(target, signal),
      second.forwardLoopback!(target, signal),
    ]);
    expect(aPort).toBe(reused);
    expect(new Set([aPort, bPort, workspacePort]).size).toBe(3);
    expect(dials.filter((item) => item.source === "first")).toHaveLength(1);
    const url = (port: number, path = "/docs?q=one#anchor") =>
      `http://127.0.0.1:${port}${path}`;
    const request = (port: number) =>
      fetch(url(port), { signal: AbortSignal.timeout(3000) }).then((response) => response.text());
    expect(await Promise.all([request(aPort), request(bPort), request(workspacePort)]))
      .toEqual(["first /docs?q=one", "second /docs?q=one", "local /docs?q=one"]);
    await expect(second.forwardLoopback!({ host: "localhost", port: 1 }, signal)).rejects.toThrow();
    await expect(second.forwardLoopback!({ host: "192.0.2.1", port: workspacePort }, signal))
      .rejects.toThrow("valid workspace loopback");
    const response = await fetch(url(aPort, "/events"), { signal: AbortSignal.timeout(4000) });
    const reader = response.body!.getReader();
    expect(Buffer.from((await reader.read()).value!).toString()).toBe("first");
    const ended = reader.read().then(({ done }) => done, () => true);
    service.disconnect(a.id);
    expect(await ended).toBe(true);
    await longConnectionClosed.promise;
    await expect(request(aPort)).rejects.toThrow();
    expect(await request(bPort)).toBe("second /docs?q=one");
    expect(await request(workspacePort)).toBe("local /docs?q=one");
    await service.connect(a.id, "fixture");
    await expect(Promise.resolve().then(() => first.forwardLoopback!(target, signal)))
      .rejects.toThrow("SSH connection has closed");
    const fresh = await service.pty(a.uri, 80, 24);
    const newPort = await fresh.forwardLoopback!(target, signal);
    expect(await request(newPort)).toBe("first /docs?q=one");
    active.get("first")!.end();
    await expect.poll(() => service.connected(a.id)).toBe(false);
    await expect(request(newPort)).rejects.toThrow();
    expect(await request(bPort)).toBe("second /docs?q=one");
  } finally {
    for (const peer of peers) peer.end();
    await service.close();
    await Promise.all([
      ...servers.map((server) => new Promise<void>((done) => server.close(() => done()))),
      ...endpoints.map((server) => new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      })),
    ]);
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
