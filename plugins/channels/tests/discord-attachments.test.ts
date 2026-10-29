import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { createDiscordAdapter } from "../src/adapters/discord";
import type { ChannelAccount, ChannelMessage } from "../src/types";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

const files = [
  { name: "picture.png", mimeType: "image/png", kind: "image", bytes: [1, 2] },
  { name: "voice.ogg", mimeType: "audio/ogg", kind: "audio", bytes: [3, 4] },
  { name: "clip.mp4", mimeType: "video/mp4", kind: "video", bytes: [5, 6] },
  {
    name: "document.pdf",
    mimeType: "application/pdf",
    kind: "file",
    bytes: [7, 8],
  },
] as const;

async function fixture(
  options: {
    proxy?: boolean;
    credentials?: "field" | "url";
    fail?: boolean;
    hang?: boolean;
  } = {},
) {
  const sockets = new Set<Duplex>();
  const downloads: { path: string; authorization?: string }[] = [];
  const notices: { content: string; allowed_mentions: { parse: string[] } }[] =
    [];
  const tunnels: { authority?: string; authorization?: string }[] = [];
  const originRequests: {
    path: string;
    authorization?: string;
    proxyAuthorization?: string;
  }[] = [];
  const recordOrigin = (request: IncomingMessage) => {
    originRequests.push({
      path: request.url || "",
      authorization: request.headers.authorization,
      proxyAuthorization: request.headers["proxy-authorization"],
    });
  };
  let pending: ServerResponse | undefined;
  const origin = createServer(async (request, response) => {
    recordOrigin(request);
    const path = request.url || "";
    if (path === "/users/@me") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ id: "bot", bot: true }));
    } else if (path === "/gateway/bot") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ url: `ws://127.0.0.1:${originPort}` }));
    } else if (path.startsWith("/files/")) {
      downloads.push({ path, authorization: request.headers.authorization });
      if (options.hang) {
        pending = response;
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.write(Buffer.from([1]));
        return;
      }
      const file = files.find((file) => path === `/files/${file.name}`);
      if (!file || (options.fail && file.name === "voice.ogg")) {
        response.writeHead(503);
        response.end("Private diagnostic detail must stay out of the channel");
      } else {
        response.setHeader("content-type", file.mimeType);
        response.end(Buffer.from(file.bytes));
      }
    } else if (path === "/channels/room/messages") {
      let body = "";
      for await (const chunk of request) body += chunk;
      notices.push(JSON.parse(body));
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ id: "notice" }));
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  origin.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  const gateway = new WebSocketServer({ server: origin });
  origin.on("upgrade", recordOrigin);
  gateway.on("connection", (socket) => {
    socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }));
    socket.on("message", (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.op === 2)
        socket.send(
          JSON.stringify({
            op: 0,
            t: "READY",
            s: 1,
            d: { session_id: "fixture" },
          }),
        );
      else if (frame.op === 6)
        socket.send(JSON.stringify({ op: 0, t: "RESUMED", s: 2, d: {} }));
    });
  });
  origin.listen(0, "127.0.0.1");
  await once(origin, "listening");
  const address = origin.address();
  if (!address || typeof address === "string")
    throw new Error("Missing origin port");
  const originPort = address.port;
  cleanups.push(async () => {
    for (const socket of gateway.clients) socket.terminate();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    await new Promise<void>((resolve) => origin.close(() => resolve()));
  });

  const proxy = createServer();
  proxy.on("connect", (request, downstream, head) => {
    tunnels.push({
      authority: request.url,
      authorization: request.headers["proxy-authorization"],
    });
    if (
      request.headers["proxy-authorization"] !== "Basic Zml4dHVyZTpzZWNyZXQ="
    ) {
      downstream.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fixture"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
      );
      return;
    }
    const upstream = connect(originPort, "127.0.0.1");
    sockets.add(upstream);
    sockets.add(downstream);
    upstream.on("error", () => downstream.destroy());
    downstream.on("error", () => upstream.destroy());
    upstream.on("close", () => {
      sockets.delete(upstream);
      downstream.destroy();
    });
    downstream.on("close", () => {
      sockets.delete(downstream);
      upstream.destroy();
    });
    upstream.on("connect", () => {
      downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      downstream.pipe(upstream);
      upstream.pipe(downstream);
    });
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const proxyAddress = proxy.address();
  if (!proxyAddress || typeof proxyAddress === "string")
    throw new Error("Missing proxy port");
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  });
  const controller = new AbortController();
  const received: ChannelMessage[] = [];
  const host = {
    signal: controller.signal,
    receive: vi.fn(async (message: ChannelMessage) => {
      received.push(message);
    }),
    status: vi.fn(),
  };
  const account: ChannelAccount = {
    id: "discord-attachments",
    kind: "discord",
    name: "Discord",
    enabled: true,
    projectId: "project",
    fields: {
      bot_token: "fixture-token",
      api_base: `http://127.0.0.1:${originPort}`,
      ...(options.proxy
        ? {
            http_proxy: `http://${options.credentials === "url" ? "fixture:secret" : "ignored:wrong"}@127.0.0.1:${proxyAddress.port}`,
            ...(options.credentials === "url"
              ? {}
              : { http_proxy_auth: "fixture:secret" }),
          }
        : {}),
    },
    selection: { profileId: "local", model: "test", reasoningEffort: "medium" },
    responseMode: "invoke",
    showThinking: false,
    showToolHints: false,
  };
  const adapter = createDiscordAdapter(account, host);
  cleanups.push(() => adapter.stop());
  await adapter.start();
  await vi.waitFor(() => expect(host.status).toHaveBeenCalledWith("connected"));
  const send = (
    selected = files.slice(),
    patch: Record<string, unknown> = {},
  ) => {
    const socket = [...gateway.clients][0];
    if (!socket) throw new Error("Missing gateway client");
    socket.send(
      JSON.stringify({
        op: 0,
        t: "MESSAGE_CREATE",
        s: 2,
        d: {
          id: "incoming",
          channel_id: "room",
          guild_id: "guild",
          author: { id: "user" },
          mentions: [{ id: "bot" }],
          content: "",
          attachments: selected.map((file) => ({
            filename: file.name,
            content_type: file.mimeType,
            // The origin listens only on .1; this .2 address works through the proxy.
            url: `http://${options.proxy ? "127.0.0.2" : "127.0.0.1"}:${originPort}/files/${file.name}`,
          })),
          ...patch,
        },
      }),
    );
  };
  return {
    adapter,
    host,
    received,
    downloads,
    notices,
    tunnels,
    originRequests,
    send,
    pending: () => pending,
  };
}

describe("Discord inbound attachment downloads", () => {
  it.each([undefined, "field", "url"] as const)(
    "hydrates all attachment kinds before receipt with proxy credentials=%s",
    async (credentials) => {
      const proxy = credentials !== undefined;
      const value = await fixture({ proxy, credentials });
      value.send();
      await vi.waitFor(() => expect(value.received).toHaveLength(1));
      expect(value.received[0].text).toBe("");
      expect(value.received[0].attachments).toEqual(
        files.map((file) => ({
          name: file.name,
          mimeType: file.mimeType,
          kind: file.kind,
          data: new Uint8Array(file.bytes),
        })),
      );
      expect(value.downloads.map((download) => download.path)).toEqual(
        files.map((file) => `/files/${file.name}`),
      );
      expect(value.downloads.every((download) => !download.authorization)).toBe(
        true,
      );
      expect(value.host.receive).toHaveBeenCalledTimes(1);
      if (proxy) {
        expect(
          value.tunnels.some((tunnel) =>
            tunnel.authority?.startsWith("127.0.0.2:"),
          ),
        ).toBe(true);
        expect(
          value.tunnels.every(
            (tunnel) => tunnel.authorization === "Basic Zml4dHVyZTpzZWNyZXQ=",
          ),
        ).toBe(true);
        expect(
          value.originRequests.some((request) => request.path === "/users/@me"),
        ).toBe(true);
        expect(
          value.originRequests.some((request) =>
            request.path.startsWith("/?v=10&encoding=json"),
          ),
        ).toBe(true);
        expect(
          value.originRequests.filter((request) =>
            request.path.startsWith("/files/"),
          ),
        ).toHaveLength(files.length);
      } else expect(value.tunnels).toEqual([]);
      expect(
        value.originRequests.every((request) => !request.proxyAuthorization),
      ).toBe(true);
      for (const request of value.originRequests)
        expect(request.authorization).toBe(
          ["/users/@me", "/gateway/bot"].includes(request.path)
            ? "Bot fixture-token"
            : undefined,
        );
    },
  );

  it("reports a failed attachment through connection status without dispatching a partial message", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const value = await fixture({ proxy: true, fail: true });
    value.send(files.slice(0, 2), { content: "Read both attachments" });
    await vi.waitFor(() =>
      expect(value.host.status).toHaveBeenCalledWith(
        "error",
        "Connection failed. Check the account settings and reconnect.",
      ),
    );
    expect(value.host.receive).not.toHaveBeenCalled();
    expect(value.downloads.map((download) => download.path)).toEqual([
      "/files/picture.png",
      "/files/voice.ogg",
    ]);
    expect(value.notices).toEqual([]);
    await vi.waitFor(
      () =>
        expect(
          value.host.status.mock.calls.filter(
            ([state]) => state === "connected",
          ),
        ).toHaveLength(2),
      { timeout: 4000 },
    );
    value.send([], { id: "following", content: "A later text message" });
    await vi.waitFor(() => expect(value.received).toHaveLength(1));
    expect(value.received[0].id).toBe("following");
  });

  it("cancels an in-flight proxied download when stopped without delivering or posting an error", async () => {
    const value = await fixture({ proxy: true, hang: true });
    value.send(files.slice(0, 1));
    await vi.waitFor(() => expect(value.pending()).toBeDefined());
    const response = value.pending()!;
    await value.adapter.stop();
    await vi.waitFor(() => expect(response.destroyed).toBe(true));
    expect(value.host.receive).not.toHaveBeenCalled();
    expect(value.notices).toEqual([]);
    expect(
      value.host.status.mock.calls.some(([state]) => state === "error"),
    ).toBe(false);
  });
});
