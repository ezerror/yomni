import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createYuanbaoAdapter,
  parseYuanbaoMessage,
} from "../src/adapters/yuanbao.js";
import {
  decodeYuanbaoFrame,
  yuanbaoAuth,
  yuanbaoCosSignature,
  yuanbaoField,
  yuanbaoFields,
  yuanbaoFrame,
  yuanbaoMessagePayload,
  yuanbaoNumber,
  yuanbaoSignature,
  yuanbaoVarint,
} from "../src/adapters/yuanbao-protocol.js";
import type {
  ChannelAccount,
  ChannelAdapterHost,
  ChannelMessage,
} from "../src/types.js";

const account = (fields: Record<string, unknown> = {}): ChannelAccount => ({
  id: "yuanbao",
  name: "Yuanbao",
  kind: "yuanbao",
  enabled: true,
  projectId: "project",
  selection: {} as ChannelAccount["selection"],
  fields: { app_key: "app", app_secret: "secret", ...fields },
  responseMode: "stream",
  showThinking: false,
  showToolHints: false,
});
const resources: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const cleanup of resources.splice(0).reverse()) await cleanup();
});

describe("Yuanbao binary transport", () => {
  it("matches golden protobuf frames and HMAC/COS signatures from pinned octop-gateway", () => {
    expect(
      yuanbaoFrame({
        command: "ping",
        module: "conn_access",
        id: "ping_1",
        sequence: 1,
      }).toString("hex"),
    ).toBe("0a1d120470696e671801220670696e675f312a0b636f6e6e5f616363657373");
    expect(
      yuanbaoAuth("bot", "web", "token", "", "win32").toString("hex"),
    ).toBe(
      "0a057962426f7412110a03626f7412037765621a05746f6b656e1a1a0a05312e302e30120577696e333252023137c20105312e302e30",
    );
    expect(
      yuanbaoMessagePayload({
        id: "c2c_1",
        from: "bot",
        to: "user",
        group: false,
        body: [{ msg_type: "TIMTextElem", msg_content: { text: "hello" } }],
      }).toString("hex"),
    ).toBe(
      "0a056332635f311204757365721a03626f742a160a0b54494d54657874456c656d12070a0568656c6c6f",
    );
    expect(
      yuanbaoSignature("secret", "nonce", "2026-10-29T12:00:00+08:00", "app"),
    ).toBe("2750eed08118b9b788e124c87203b3de7b2efe07a1d8694e28dd104990cbc83a");
    expect(
      yuanbaoCosSignature(
        "put",
        "/sample.txt",
        {
          host: "bucket.cos.accelerate.myqcloud.com",
          "content-type": "text/plain",
          "x-cos-security-token": "token",
        },
        "id",
        "secret",
        1000,
        3600,
      ),
    ).toBe(
      "q-sign-algorithm=sha1&q-ak=id&q-sign-time=1000;4600&q-key-time=1000;4600&q-header-list=content-type;host;x-cos-security-token&q-url-param-list=&q-signature=37b68400873cfe9a6eb5bb0736d867a6eeb76a41",
    );
  });

  it("supports 64-bit varints and rejects truncated/invalid frames", () => {
    const fields = yuanbaoFields(yuanbaoField(4, 1793250000000n));
    expect(yuanbaoNumber(fields, 4)).toBe(1793250000000);
    expect(yuanbaoVarint(-1)).toHaveLength(10);
    expect(() => yuanbaoFields(Buffer.from([0x0a, 0x05, 0x01]))).toThrow(
      "Truncated",
    );
    expect(() =>
      yuanbaoFields(Buffer.from([0x08, ...new Array(11).fill(0xff)])),
    ).toThrow();
    const decoded = decodeYuanbaoFrame(
      yuanbaoFrame(
        {
          type: 2,
          command: "inbound_message",
          id: "push",
          module: "biz",
          sequence: 42,
          ack: true,
        },
        Buffer.from("hello"),
      ),
    );
    expect(decoded).toMatchObject({
      head: { type: 2, ack: true, id: "push", sequence: 42 },
      data: Buffer.from("hello"),
    });
  });

  it("normalizes group/DM media and ignores the bot's own echoes", () => {
    const message = parseYuanbaoMessage(
      {
        from_account: "user",
        group_code: "group",
        msg_id: "message",
        sender_nickname: "Name",
        msg_body: [
          { msg_type: "TIMTextElem", msg_content: { text: "hello" } },
          {
            msg_type: "TIMImageElem",
            msg_content: {
              image_info_array: [{ url: "https://example.test/image" }],
            },
          },
        ],
      },
      "bot",
    );
    expect(message).toMatchObject({
      conversationId: "group",
      senderId: "user",
      group: true,
      text: "hello",
      attachments: [{ kind: "image", url: "https://example.test/image" }],
    });
    expect(
      parseYuanbaoMessage({ from_account: "bot", msg_body: [] }, "bot"),
    ).toBeUndefined();
  });

  it("runs real REST signing plus socket auth/ACK/reply and stops delivery on shutdown", async () => {
    const requests: Record<string, unknown>[] = [];
    const uploads: { url: string; init?: RequestInit }[] = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (
          url.startsWith("https://test-bucket.cos.accelerate.myqcloud.com/")
        ) {
          uploads.push({ url, init });
          return new Response("", { status: 200 });
        }
        return realFetch(input, init);
      }),
    );
    const http = createServer(async (request, response) => {
      let body = "";
      for await (const bytes of request) body += bytes;
      const data = JSON.parse(body || "{}");
      requests.push(data);
      response.setHeader("content-type", "application/json");
      if (request.url === "/api/resource/genUploadInfo") {
        expect(request.headers["x-id"]).toBe("bot");
        expect(request.headers["x-token"]).toBe("signed-token");
        expect(data.fileName).toBe("sample.png");
        response.end(
          JSON.stringify({
            code: 0,
            data: {
              bucketName: "test-bucket",
              location: "files/sample.png",
              encryptTmpSecretId: "cos-id",
              encryptTmpSecretKey: "cos-key",
              encryptToken: "cos-session",
              startTime: 1000,
              expiredTime: Math.floor(Date.now() / 1000) + 3600,
              resourceUrl: "https://resource.test/sample.png",
            },
          }),
        );
      } else {
        expect(data.signature).toBe(
          yuanbaoSignature("secret", data.nonce, data.timestamp, "app"),
        );
        response.end(
          JSON.stringify({
            code: 0,
            data: {
              token: "signed-token",
              bot_id: "bot",
              source: "web",
              duration: 3600,
            },
          }),
        );
      }
    });
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    resources.push(
      () => new Promise<void>((resolve) => http.close(() => resolve())),
    );
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    resources.push(
      () =>
        new Promise<void>((resolve) => {
          for (const client of server.clients) client.terminate();
          server.close(() => resolve());
        }),
    );
    let socket!: WebSocket;
    const frames: ReturnType<typeof decodeYuanbaoFrame>[] = [];
    server.on("connection", (client) => {
      socket = client;
      client.on("message", (bytes) => {
        const frame = decodeYuanbaoFrame(Buffer.from(bytes as Buffer));
        frames.push(frame);
        if (frame.head.type === 0)
          client.send(
            yuanbaoFrame({ ...frame.head, type: 1 }, yuanbaoField(1, 0)),
          );
      });
    });
    const received: ChannelMessage[] = [];
    const ports: ChannelAdapterHost = {
      signal: new AbortController().signal,
      receive: vi.fn(async (message) => {
        received.push(message);
      }),
      status: vi.fn(),
    };
    const adapter = createYuanbaoAdapter(
      account({
        api_domain: `http://127.0.0.1:${(http.address() as { port: number }).port}`,
        ws_url: `ws://127.0.0.1:${(server.address() as { port: number }).port}`,
      }),
      ports,
    );
    resources.push(() => adapter.stop());
    await adapter.start();
    expect(requests).toHaveLength(1);
    expect(frames[0].head.command).toBe("auth-bind");
    expect(ports.status).toHaveBeenLastCalledWith("connected");
    const inbound = {
      from_account: "user",
      msg_id: "message",
      msg_body: [{ msg_type: "TIMTextElem", msg_content: { text: "hello" } }],
    };
    const push = yuanbaoFrame(
      {
        type: 2,
        command: "inbound_message",
        id: "push",
        module: "yuanbao_openclaw_proxy",
        sequence: 44,
        ack: true,
      },
      Buffer.from(JSON.stringify(inbound)),
    );
    socket.send(push);
    socket.send(push);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await vi.waitFor(() =>
      expect(
        frames.some(
          (frame) => frame.head.type === 3 && frame.head.id === "push",
        ),
      ).toBe(true),
    );
    await adapter.send(received[0], { text: "partial", final: false });
    expect(
      frames.filter((frame) => frame.head.command === "send_c2c_message"),
    ).toHaveLength(0);
    const image = Buffer.alloc(24);
    Buffer.from("89504e470d0a1a0a", "hex").copy(image);
    image.writeUInt32BE(100, 16);
    image.writeUInt32BE(80, 20);
    await adapter.send(received[0], {
      text: "final",
      final: true,
      attachments: [
        {
          name: "sample.png",
          mimeType: "image/png",
          kind: "image",
          data: image,
        },
      ],
    });
    await vi.waitFor(() =>
      expect(
        frames.filter((frame) => frame.head.command === "send_c2c_message"),
      ).toHaveLength(1),
    );
    expect(uploads).toHaveLength(1);
    expect(uploads[0].url).toBe(
      "https://test-bucket.cos.accelerate.myqcloud.com/files/sample.png",
    );
    expect(Buffer.from(uploads[0].init!.body as Uint8Array)).toEqual(image);
    expect(
      (uploads[0].init!.headers as Record<string, string>).Authorization,
    ).toContain("q-ak=cos-id");
    const messagePayload = yuanbaoFields(
      frames.find((frame) => frame.head.command === "send_c2c_message")!.data,
    );
    expect(messagePayload.get(5)).toHaveLength(2);
    await adapter.stop();
    expect(ports.receive).toHaveBeenCalledTimes(1);
  });

  it("returns real QR-bound credentials and invalidates the opaque setup token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (input: string | URL | Request) =>
          new Response(
            JSON.stringify({
              code: 0,
              data: String(input).includes("get-scan-bind-code")
                ? {
                    scan_code: "scan-secret",
                    access_code: "access-secret",
                    scan_url: "https://example.test/bind",
                    expires_in: 900,
                  }
                : {
                    status: 2,
                    app_key: "app-result",
                    app_secret: "secret-result",
                  },
            }),
            { headers: { "content-type": "application/json" } },
          ),
      ),
    );
    const adapter = createYuanbaoAdapter(account(), {
      signal: new AbortController().signal,
      receive: async () => {},
      status: () => {},
    });
    resources.push(() => adapter.stop());
    const begin = await adapter.setup!({ action: "begin" });
    expect(begin.token).not.toBe("scan-secret");
    expect(begin.verificationUrl).toBe("https://example.test/bind");
    const result = await adapter.setup!({ action: "poll", token: begin.token });
    expect(result).toMatchObject({
      status: "success",
      fields: { app_key: "app-result", app_secret: "secret-result" },
    });
    expect(
      await adapter.setup!({ action: "poll", token: begin.token }),
    ).toEqual({ status: "expired" });
  });
});
