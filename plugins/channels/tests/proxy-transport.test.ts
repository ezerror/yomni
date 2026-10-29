import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { accountProxy } from "../src/adapters/account-proxy";
import {
  downloadBytes,
  jsonBody,
  requestJson,
} from "../src/adapters/enterprise-common";
import type { ChannelAccount } from "../src/types";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

async function fixture() {
  const sockets = new Set<Duplex>();
  const requests: {
    path: string;
    method?: string;
    contentType?: string;
    authorization?: string;
    body: string;
  }[] = [];
  const tunnels: { authority?: string; authorization?: string }[] = [];
  let pending: ServerResponse | undefined;
  const origin = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push({
      path: request.url || "",
      method: request.method,
      contentType: request.headers["content-type"],
      authorization: request.headers.authorization,
      body,
    });
    if (request.url === "/hang-json") {
      pending = response;
      return;
    }
    if (request.url === "/hang-download") {
      pending = response;
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.write(Buffer.from([1]));
      return;
    }
    if (request.url === "/download") {
      response.end(Buffer.from([1, 2, 3, 4]));
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: true }));
  });
  origin.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
  });
  origin.listen(0, "127.0.0.1");
  await once(origin, "listening");
  const originAddress = origin.address();
  if (!originAddress || typeof originAddress === "string")
    throw new Error("Missing origin port");
  const proxy = createServer();
  proxy.on("connect", (request, socket, head) => {
    tunnels.push({
      authority: request.url,
      authorization: request.headers["proxy-authorization"],
    });
    sockets.add(socket);
    socket.on("error", () => {});
    // This fixture only forwards to its own loopback origin, never to the
    // authority supplied by the request or any external network destination.
    const upstream = connect(originAddress.port, "127.0.0.1");
    sockets.add(upstream);
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
    upstream.on("connect", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const proxyAddress = proxy.address();
  if (!proxyAddress || typeof proxyAddress === "string")
    throw new Error("Missing proxy port");
  const controller = new AbortController();
  const account: ChannelAccount = {
    id: "transport-fixture",
    kind: "discord",
    name: "Transport fixture",
    projectId: "project",
    enabled: true,
    fields: {
      http_proxy: `http://127.0.0.1:${proxyAddress.port}`,
      http_proxy_auth: "fixture-user:fixture-password",
    },
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium",
    },
    responseMode: "invoke",
    showThinking: false,
    showToolHints: false,
  };
  const settings = accountProxy(account, controller.signal);
  // Model Electron's global wrapper: it ignores dispatcher and returns a direct
  // origin failure. No global call in this test is allowed to use the network.
  const globalFetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(
      async () => new Response("unauthorized", { status: 401 }),
    );
  cleanups.push(async () => {
    controller.abort();
    pending?.destroy();
    for (const socket of sockets) socket.destroy();
    await Promise.all([
      new Promise<void>((resolve) => proxy.close(() => resolve())),
      new Promise<void>((resolve) => origin.close(() => resolve())),
    ]);
  });
  const url = (path: string) => `http://127.0.0.1:${originAddress.port}${path}`;
  return { settings, globalFetch, requests, tunnels, url };
}

describe("channel account proxy transport", () => {
  it("uses an explicit account proxy for JSON despite an Electron global wrapper", async () => {
    const value = await fixture();
    await expect(
      requestJson(
        value.url("/json"),
        new AbortController().signal,
        value.settings.request,
      ),
    ).resolves.toEqual({ ok: true });
    expect(value.globalFetch).not.toHaveBeenCalled();
    expect(value.tunnels).toHaveLength(1);
    expect(value.tunnels[0].authorization).toBe(
      `Basic ${Buffer.from("fixture-user:fixture-password").toString("base64")}`,
    );
    expect(value.requests[0].path).toBe("/json");
  });

  it("uses an explicit account proxy for streamed attachment bytes and headers", async () => {
    const value = await fixture();
    const bytes = await downloadBytes(
      value.url("/download"),
      new AbortController().signal,
      { Authorization: "Bearer attachment-token" },
      value.settings.request,
    );
    expect([...bytes]).toEqual([1, 2, 3, 4]);
    expect(value.globalFetch).not.toHaveBeenCalled();
    expect(value.tunnels).toHaveLength(1);
    expect(value.requests[0].authorization).toBe("Bearer attachment-token");
  });

  it("uses an explicit account proxy for POST JSON bodies", async () => {
    const value = await fixture();
    await requestJson(value.url("/json"), new AbortController().signal, {
      ...value.settings.request,
      ...jsonBody({ text: "proxy request" }),
    });
    expect(value.globalFetch).not.toHaveBeenCalled();
    expect(value.requests[0]).toMatchObject({
      method: "POST",
      contentType: "application/json",
      body: '{"text":"proxy request"}',
    });
  });

  it("uses an explicit account proxy for global FormData and Blob upload bodies", async () => {
    const value = await fixture();
    const form = new FormData();
    form.set("chat_id", "fixture-room");
    form.set(
      "document",
      new Blob(["attachment content"], { type: "text/plain" }),
      "fixture.txt",
    );
    await requestJson(value.url("/json"), new AbortController().signal, {
      ...value.settings.request,
      method: "POST",
      body: form,
    });
    expect(value.globalFetch).not.toHaveBeenCalled();
    expect(value.requests[0].method).toBe("POST");
    expect(value.requests[0].contentType).toContain(
      "multipart/form-data; boundary=",
    );
    expect(value.requests[0].body).toContain('name="chat_id"');
    expect(value.requests[0].body).toContain("fixture-room");
    expect(value.requests[0].body).toContain('filename="fixture.txt"');
    expect(value.requests[0].body).toContain("attachment content");
  });

  it("keeps ordinary requests on the host global fetch when no dispatcher exists", async () => {
    const value = await fixture();
    value.globalFetch.mockImplementation(async (input) =>
      String(input).endsWith("/json")
        ? new Response(JSON.stringify({ hostProxy: true }), {
            headers: { "content-type": "application/json" },
          })
        : new Response(new Uint8Array([7, 8])),
    );
    await expect(
      requestJson(value.url("/json"), new AbortController().signal),
    ).resolves.toEqual({ hostProxy: true });
    expect([
      ...(await downloadBytes(
        value.url("/download"),
        new AbortController().signal,
      )),
    ]).toEqual([7, 8]);
    await expect(
      requestJson(value.url("/json"), new AbortController().signal, {
        dispatcher: undefined,
      } as RequestInit),
    ).resolves.toEqual({ hostProxy: true });
    expect(value.globalFetch).toHaveBeenCalledTimes(3);
    expect(value.tunnels).toEqual([]);
    expect(value.requests).toEqual([]);
  });

  it.each(["json", "download"])(
    "preserves caller cancellation during a proxied %s request",
    async (kind) => {
      const value = await fixture();
      const controller = new AbortController();
      const reason = new Error("fixture cancelled");
      const operation =
        kind === "json"
          ? requestJson(
              value.url("/hang-json"),
              controller.signal,
              value.settings.request,
            )
          : downloadBytes(
              value.url("/hang-download"),
              controller.signal,
              undefined,
              value.settings.request,
            );
      const result = operation.catch((error: unknown) => error);
      await vi.waitFor(() => expect(value.requests).toHaveLength(1));
      controller.abort(reason);
      expect(await result).toBe(reason);
      expect(value.globalFetch).not.toHaveBeenCalled();
    },
  );

  it("retains the JSON and attachment timeout budgets", async () => {
    const value = await fixture();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await requestJson(
      value.url("/json"),
      new AbortController().signal,
      value.settings.request,
    );
    await downloadBytes(
      value.url("/download"),
      new AbortController().signal,
      undefined,
      value.settings.request,
    );
    expect(timeout.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([
      35_000, 60_000,
    ]);
  });

  it("still cancels a download that exceeds the 50 MB limit", async () => {
    const value = await fixture();
    const cancel = vi.fn();
    value.globalFetch.mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(50 * 1024 * 1024 + 1));
          },
          cancel,
        }),
      ),
    );
    await expect(
      downloadBytes(value.url("/download"), new AbortController().signal),
    ).rejects.toThrow("50 MB channel limit");
    expect(cancel).toHaveBeenCalledOnce();
  });
});
