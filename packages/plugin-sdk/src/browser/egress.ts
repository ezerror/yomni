import { createServer, request } from "node:http";
import { connect, type Socket } from "node:net";
import { lookup } from "node:dns/promises";
import { publicAddress, webUrl } from "../net";

/** Chromium uses this per-operation proxy so public-address validation applies to the actual socket. */
export async function browserEgress(
  signal: AbortSignal,
  upstream = "",
  blocked: readonly RegExp[] = [],
  trace?: (phase: string, details?: Record<string, unknown>) => void,
) {
  const sockets = new Set<Socket>();
  const proxy = upstream ? new URL(upstream) : undefined;
  if (
    proxy &&
    (proxy.protocol !== "http:" ||
      proxy.username ||
      proxy.password ||
      proxy.pathname !== "/")
  )
    throw new Error("Proxy must be an HTTP proxy URL without credentials");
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
    if (proxy) {
      trace?.("dns.delegated", { host: url.hostname });
      return { address: url.hostname.replace(/^\[|\]$/g, ""), family: 0 };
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
    return addresses.find((item) => item.family === 4) ?? addresses[0]!;
  };
  const tunnel = async (address: string, port: number): Promise<Socket> => {
    trace?.("socket.connect", {
      address,
      port,
      route: proxy ? "http-proxy" : "direct",
    });
    if (!proxy)
      return new Promise((resolve, reject) => {
        const socket = track(connect({ host: address, port }));
        socket.once("error", reject);
        socket.setTimeout(10000, () =>
          socket.destroy(new Error("CONNECT_TIMEOUT")),
        );
        socket.once("connect", () => {
          socket.setTimeout(0);
          trace?.("socket.connected", { address, port });
          resolve(socket);
        });
      });
    return new Promise((resolve, reject) => {
      const destination = `${address.includes(":") ? `[${address}]` : address}:${port}`;
      const req = request(proxy, {
        method: "CONNECT",
        path: destination,
        headers: { Host: destination },
        signal,
        agent: false,
      });
      req.setTimeout(15000, () => req.destroy(new Error("PROXY_TIMEOUT")));
      req.once("connect", (res, socket, head) => {
        track(socket);
        if (res.statusCode !== 200) {
          socket.destroy();
          reject(new Error(`PROXY_CONNECT_${res.statusCode}`));
        } else {
          if (head.length) socket.unshift(head);
          resolve(socket);
        }
      });
      req.once("error", reject);
      req.end();
    });
  };
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = webUrl(incoming.url ?? "");
      const address = await target(url);
      const socket = await tunnel(address.address, Number(url.port || 80));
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
  server.on("connection", (socket) => {
    track(socket);
    socket.setTimeout(30000, () => socket.destroy());
    if (sockets.size > 128 || signal.aborted) socket.destroy();
  });
  server.on("connect", async (req, client, head) => {
    try {
      const url = new URL(`https://${req.url ?? ""}`);
      const address = await target(url);
      const socket = await tunnel(address.address, Number(url.port || 443));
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
