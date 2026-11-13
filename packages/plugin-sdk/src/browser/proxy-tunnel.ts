import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, type Socket } from "node:net";
import { once } from "node:events";

/** Shared browser egress transport. Routing decisions belong to the network provider. */
export async function proxyTunnel(
  proxy: URL,
  address: string,
  port: number,
  signal: AbortSignal,
  track: (socket: Socket) => Socket,
): Promise<Socket> {
  signal.throwIfAborted();
  if (proxy.protocol === "http:" || proxy.protocol === "https:") {
    return new Promise((resolve, reject) => {
      const destination = `${address.includes(":") ? `[${address}]` : address}:${port}`;
      const authorization =
        proxy.username || proxy.password
          ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}`
          : undefined;
      const request = proxy.protocol === "https:" ? httpsRequest : httpRequest;
      const req = request(proxy, {
        method: "CONNECT",
        path: destination,
        headers: {
          Host: destination,
          ...(authorization ? { "Proxy-Authorization": authorization } : {}),
        },
        signal,
        agent: false,
      });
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
  }
  if (!["socks:", "socks5:", "socks5h:"].includes(proxy.protocol))
    throw new Error("Unsupported application proxy protocol");
  const socket = track(
    connect({
      host: proxy.hostname.replace(/^\[|\]$/g, ""),
      port: Number(proxy.port || 1080),
      signal,
    }),
  );
  // Keep the stream paused and read exact lengths so no destination bytes are lost.
  const read = async (length: number): Promise<Buffer> => {
    while (true) {
      signal.throwIfAborted();
      const value = socket.read(length) as Buffer | null;
      if (value) return value;
      if (socket.destroyed || socket.readableEnded)
        throw new Error("Proxy connection closed");
      await once(socket, "readable", { signal: handshakeSignal });
    }
  };
  const closed = new AbortController();
  const handshakeSignal = AbortSignal.any([signal, closed.signal]);
  const onError = (error: Error) => closed.abort(error);
  const onClose = () => closed.abort(new Error("Proxy connection closed"));
  socket.on("error", onError);
  socket.on("close", onClose);
  socket.on("end", onClose);
  try {
    await once(socket, "connect", { signal });
    const user = Buffer.from(decodeURIComponent(proxy.username));
    const pass = Buffer.from(decodeURIComponent(proxy.password));
    if (user.length > 255 || pass.length > 255)
      throw new Error("Invalid SOCKS credentials");
    socket.write(
      user.length || pass.length
        ? Buffer.from([5, 2, 0, 2])
        : Buffer.from([5, 1, 0]),
    );
    const greeting = await read(2);
    if (greeting[0] !== 5 || ![0, 2].includes(greeting[1]!))
      throw new Error("SOCKS authentication unavailable");
    if (greeting[1] === 2) {
      socket.write(
        Buffer.concat([
          Buffer.from([1, user.length]),
          user,
          Buffer.from([pass.length]),
          pass,
        ]),
      );
      const auth = await read(2);
      if (auth[0] !== 1 || auth[1] !== 0)
        throw new Error("SOCKS authentication failed");
    }
    const host = Buffer.from(address);
    if (!host.length || host.length > 255)
      throw new Error("Invalid proxy destination");
    socket.write(
      Buffer.concat([
        Buffer.from([5, 1, 0, 3, host.length]),
        host,
        Buffer.from([port >> 8, port & 255]),
      ]),
    );
    const result = await read(4);
    if (result[0] !== 5 || result[1] !== 0)
      throw new Error(`SOCKS_CONNECT_${result[1]}`);
    const length =
      result[3] === 1
        ? 4
        : result[3] === 4
          ? 16
          : result[3] === 3
            ? (await read(1))[0]!
            : 0;
    if (!length) throw new Error("Invalid SOCKS response");
    await read(length + 2);
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  } finally {
    socket.removeListener("error", onError);
    socket.removeListener("close", onClose);
    socket.removeListener("end", onClose);
  }
}
