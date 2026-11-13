import { createServer, request } from "node:http";
import { connect, type Socket } from "node:net";
import { lookup } from "node:dns/promises";
import { publicAddress, webUrl } from "../net";
import { proxyTunnel } from "./proxy-tunnel";

/** Chromium uses this per-operation proxy so public-address validation applies to the actual socket. */
export async function browserEgress(
  signal: AbortSignal,
  upstream = "",
  blocked: readonly RegExp[] = [],
  trace?: (phase: string, details?: Record<string, unknown>) => void,
  resolveProxy?: (url: string) => Promise<string>,
) {
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    return socket;
  };
  const target = async (url: URL) => {
    signal.throwIfAborted();
    if (blocked.some((rule) => rule.test(url.href)))
      throw new Error("SITE_BLOCKED");
    webUrl(url.href);
    const endpoint = resolveProxy ? await resolveProxy(url.href) : upstream;
    const proxy = endpoint ? new URL(endpoint) : undefined;
    if (proxy) {
      trace?.("dns.delegated", { host: url.hostname });
      return {
        address: url.hostname.replace(/^\[|\]$/g, ""),
        family: 0,
        proxy,
      };
    }
    trace?.("dns.start", { host: url.hostname });
    const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ""), {
      all: true,
    });
    trace?.("dns.resolved", {
      host: url.hostname,
      addresses: addresses.map((item) => item.address),
    });
    signal.throwIfAborted();
    if (
      !addresses.length ||
      addresses.some((item) => !publicAddress(item.address))
    )
      throw new Error("ADDRESS_BLOCKED");
    return {
      ...(addresses.find((item) => item.family === 4) ?? addresses[0]!),
      proxy,
    };
  };
  const tunnel = async (
    address: string,
    port: number,
    proxy?: URL,
  ): Promise<Socket> => {
    trace?.("socket.connect", {
      address,
      port,
      route: proxy ? proxy.protocol : "direct",
    });
    if (!proxy)
      return new Promise((resolve, reject) => {
        const socket = track(connect({ host: address, port, signal }));
        socket.once("error", reject);
        socket.once("connect", () => {
          trace?.("socket.connected", { address, port });
          resolve(socket);
        });
      });
    return proxyTunnel(proxy, address, port, signal, track);
  };
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = webUrl(incoming.url ?? "");
      const address = await target(url);
      const socket = await tunnel(
        address.address,
        Number(url.port || 80),
        address.proxy,
      );
      signal.throwIfAborted();
      const headers = { ...incoming.headers };
      delete headers["proxy-authorization"];
      delete headers["proxy-connection"];
      const req = request(
        url,
        {
          method: incoming.method ?? "GET",
          headers,
          createConnection: () => socket,
          signal,
        },
        (res) => {
          outgoing.writeHead(res.statusCode ?? 502, res.headers);
          res.pipe(outgoing);
        },
      );
      req.on("error", () => outgoing.destroy());
      incoming.pipe(req);
    } catch (error) {
      trace?.("http.failed", { error: String(error) });
      outgoing.writeHead(502);
      outgoing.end("Network destination unavailable");
    }
  });
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.on("connection", (socket) => {
    track(socket);
    if (signal.aborted) socket.destroy();
  });
  server.on("connect", async (req, client, head) => {
    try {
      const url = new URL(`https://${req.url ?? ""}`);
      const address = await target(url);
      const socket = await tunnel(
        address.address,
        Number(url.port || 443),
        address.proxy,
      );
      if (signal.aborted || client.destroyed) {
        socket.destroy();
        return;
      }
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) socket.write(head);
      client.pipe(socket);
      socket.pipe(client);
      client.on("error", () => socket.destroy());
      socket.on("error", () => client.destroy());
      client.on("close", () => socket.destroy());
      socket.on("close", () => client.destroy());
    } catch (error) {
      trace?.("tunnel.failed", { target: req.url, error: String(error) });
      if (!client.destroyed) client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const close = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
    signal.removeEventListener("abort", close);
  };
  signal.addEventListener("abort", close, { once: true });
  if (signal.aborted) {
    close();
    signal.throwIfAborted();
  }
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    close,
  };
}
