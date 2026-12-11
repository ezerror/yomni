import { once } from "node:events";
import { createServer, isIP, type Server, type Socket } from "node:net";
import type { BrowserLoopbackTarget } from "@yomni/contracts";
import type { Client } from "ssh2";
import { openChannel, terminateChannel } from "./ssh-operation";

interface Forward {
  controller: AbortController;
  port: Promise<number>;
  waiters: number;
  listening: boolean;
}

/** Each instance belongs to one authenticated SSH client, including across reconnects. */
export class BrowserLoopbackForwards {
  private readonly forwards = new Map<string, Forward>();
  private readonly lifetime = new AbortController();
  constructor(private readonly client: Client) {}

  async open(target: BrowserLoopbackTarget, signal: AbortSignal): Promise<number> {
    signal.throwIfAborted();
    this.lifetime.signal.throwIfAborted();
    const { host, port } = target;
    if (
      (host !== "localhost" && host !== "::1" && !(isIP(host) === 4 && host.startsWith("127."))) ||
      !Number.isInteger(port) || port < 1 || port > 65535
    )
      throw new Error("Choose a valid workspace loopback address");

    const key = `${host}:${port}`;
    let forward = this.forwards.get(key);
    if (!forward) {
      const controller = new AbortController();
      const entry: Forward = {
        controller,
        listening: false,
        waiters: 0,
        port: this.start(target, controller).then((localPort) => {
          controller.signal.throwIfAborted();
          entry.listening = true;
          return localPort;
        }).catch((error: unknown) => {
          controller.abort();
          throw error;
        }),
      };
      this.forwards.set(key, entry);
      controller.signal.addEventListener("abort", () => {
        if (this.forwards.get(key) === entry) this.forwards.delete(key);
      }, { once: true });
      forward = entry;
    }
    const entry = forward;
    entry.waiters++;
    let cancel: () => void = () => {};
    try {
      const aborted = new Promise<never>((_resolve, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });
      });
      const localPort = await Promise.race([entry.port, aborted]);
      signal.throwIfAborted();
      entry.controller.signal.throwIfAborted();
      return localPort;
    } finally {
      signal.removeEventListener("abort", cancel);
      if (--entry.waiters === 0 && !entry.listening) entry.controller.abort();
    }
  }

  close(): void {
    this.lifetime.abort();
    for (const { controller } of this.forwards.values()) controller.abort();
  }

  private dial(target: BrowserLoopbackTarget, signal: AbortSignal, sourcePort: number) {
    return openChannel(
      this.client,
      (done) => this.client.forwardOut("127.0.0.1", sourcePort, target.host, target.port, done),
      signal,
      5_000,
    );
  }

  private async start(target: BrowserLoopbackTarget, controller: AbortController): Promise<number> {
    const { signal } = controller;
    // Fail the click before opening a browser when the remote listener cannot be reached.
    const probe = await this.dial(target, signal, 0);
    terminateChannel(probe);
    signal.throwIfAborted();
    const sockets = new Set<Socket>();
    signal.addEventListener("abort", () => {
      for (const socket of sockets) socket.destroy();
    }, { once: true });
    const serverFor = async (host: string, port: number) => {
      const server = createServer((socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        void this.pipe(socket, target, signal);
      });
      try {
        await listen(server, host, port, signal);
      } catch (error) {
        if (server.listening) server.close();
        throw error;
      }
      server.on("error", () => controller.abort());
      server.unref();
      return server;
    };
    const server = await serverFor(target.host === "::1" ? "::1" : "127.0.0.1", 0);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Workspace listener unavailable");
    if (target.host === "localhost") {
      try {
        await serverFor("::1", address.port);
      } catch (error) {
        if (!["EAFNOSUPPORT", "EADDRNOTAVAIL"].includes((error as NodeJS.ErrnoException).code ?? ""))
          throw error;
      }
    }
    return address.port;
  }

  private async pipe(socket: Socket, target: BrowserLoopbackTarget, signal: AbortSignal) {
    const local = new AbortController();
    socket.once("close", () => local.abort());
    socket.on("error", () => socket.destroy());
    socket.pause();
    try {
      const lifetime = AbortSignal.any([signal, local.signal]);
      const channel = await this.dial(target, lifetime, socket.remotePort ?? 0);
      if (lifetime.aborted) {
        terminateChannel(channel);
        return;
      }
      socket.once("close", () => terminateChannel(channel));
      channel.on("error", () => socket.destroy());
      channel.once("close", () => socket.destroy());
      socket.pipe(channel).pipe(socket);
    } catch {
      socket.destroy();
    }
  }
}

async function listen(server: Server, host: string, port: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const ready = once(server, "listening", { signal });
  server.listen({ host, port, signal });
  await ready;
}
