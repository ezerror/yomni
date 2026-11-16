import { createCipheriv, randomBytes } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { once } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import type {
  ChannelAccount,
  ChannelAdapterHost,
  ChannelMessage,
} from "../src/types";
import {
  createQqAdapter,
  decryptQqSecret,
  parseQqMessage,
} from "../src/adapters/qq";
import {
  createTelegramAdapter,
  parseTelegramMessage,
} from "../src/adapters/telegram";
import {
  createDiscordAdapter,
  parseDiscordMessage,
} from "../src/adapters/discord";
import { createMqttAdapter, parseMqttMessage } from "../src/adapters/mqtt";
import { createWecomAdapter, parseWecomMessage } from "../src/adapters/wecom";
import {
  createFeishuAdapter,
  parseFeishuMessage,
} from "../src/adapters/feishu";
import {
  createDingtalkAdapter,
  dingtalkAck,
  parseDingtalkMessage,
} from "../src/adapters/dingtalk";
import { splitText, splitUtf8 } from "../src/adapters/enterprise-common";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function account(
  kind: ChannelAccount["kind"],
  fields: Record<string, unknown> = {},
): ChannelAccount {
  return {
    id: "test",
    name: "Test",
    kind,
    fields,
    enabled: true,
    projectId: "project",
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium",
    },
    responseMode: "stream",
    showThinking: false,
    showToolHints: false,
  };
}
function host(): ChannelAdapterHost & {
  receive: ReturnType<typeof vi.fn>;
  status: ReturnType<typeof vi.fn>;
} {
  return {
    signal: new AbortController().signal,
    receive: vi.fn(async () => {}),
    status: vi.fn(),
  };
}
function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}
async function socketServer() {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  cleanups.push(async () => {
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (typeof address === "string" || !address)
    throw new Error("Missing test server address");
  return { server, url: `ws://127.0.0.1:${address.port}` };
}
async function until(check: () => boolean) {
  await vi.waitFor(() => expect(check()).toBe(true), {
    timeout: 3000,
    interval: 10,
  });
}

describe("platform normalization", () => {
  it("routes all QQ gateway chat types and only strips the bot mention", () => {
    for (const [type, destination, group] of [
      ["C2C_MESSAGE_CREATE", "c2c:user", false],
      ["GROUP_AT_MESSAGE_CREATE", "group:group", true],
      ["GROUP_MESSAGE_CREATE", "group:group", true],
      ["DIRECT_MESSAGE_CREATE", "direct:guild", false],
      ["AT_MESSAGE_CREATE", "channel:channel", true],
    ] as const) {
      const message = parseQqMessage(
        type,
        {
          id: "m",
          author: { id: "user", user_openid: "user", member_openid: "user" },
          group_openid: "group",
          guild_id: "guild",
          channel_id: "channel",
          content: "<@!bot> hello <@other>",
        },
        "bot",
      )!;
      expect(message.conversationId).toBe(destination);
      expect(message.group).toBe(group);
      expect(message.text).toBe("hello <@other>");
    }
  });
  it("retains QQ voice transcripts, inline images and authenticated QR secrets", () => {
    const message = parseQqMessage(
      "C2C_MESSAGE_CREATE",
      {
        id: "m",
        author: { user_openid: "u" },
        content: '<qqimg src="https://img.test/a.png">',
        attachments: [{ content_type: "voice", asr_refer_text: "spoken" }],
      },
      "bot",
    )!;
    expect(message.text).toBe("spoken");
    expect(message.attachments?.[0].kind).toBe("image");
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([
      iv,
      cipher.update("secret"),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64");
    expect(decryptQqSecret(encrypted, key)).toBe("secret");
    expect(() => decryptQqSecret(encrypted, randomBytes(32))).toThrow();
  });
  it("preserves Telegram forum topics and chooses the largest photo", () => {
    const message = parseTelegramMessage(
      {
        update_id: 9,
        message: {
          message_id: 2,
          chat: { id: -20, type: "supergroup" },
          from: { id: 3 },
          text: "@yomni_bot read",
          message_thread_id: 77,
          photo: [{ file_id: "small" }, { file_id: "large" }],
        },
      },
      "yomni_bot",
    )!;
    expect(message.threadId).toBe("77");
    expect(message.mentioned).toBe(true);
    expect(message.attachments?.[0].url).toBe("telegram-file:large");
    expect(
      parseTelegramMessage({
        message: {
          message_id: 1,
          chat: { id: 2 },
          from: { is_bot: true },
          text: "loop",
        },
      }),
    ).toBeUndefined();
  });
  it("normalizes Discord mentions without triggering on bot messages", () => {
    const message = parseDiscordMessage(
      {
        id: "m",
        channel_id: "c",
        guild_id: "g",
        author: { id: "u" },
        mentions: [{ id: "b" }],
        content: "<@!b> hello",
        attachments: [
          {
            filename: "a.png",
            url: "https://cdn.test/a",
            content_type: "image/png",
          },
        ],
      },
      "b",
    )!;
    expect(message.text).toBe("hello");
    expect(message.mentioned).toBe(true);
    expect(message.attachments?.[0].kind).toBe("image");
    expect(
      parseDiscordMessage(
        { id: "m", channel_id: "c", author: { bot: true }, content: "loop" },
        "b",
      ),
    ).toBeUndefined();
  });
  it("retains WeCom mixed media decryption keys in the ephemeral envelope", () => {
    const message = parseWecomMessage({
      headers: { req_id: "reply-token" },
      body: {
        msgid: "m",
        from: { userid: "u" },
        chattype: "group",
        chatid: "g",
        msgtype: "mixed",
        mixed: {
          msg_item: [
            { msgtype: "text", text: { content: "look" } },
            {
              msgtype: "image",
              image: { url: "https://cdn.test/encrypted", aeskey: "aes" },
            },
          ],
        },
      },
    })!;
    expect(message.conversationId).toBe("g");
    expect(message.text).toBe("look");
    expect(message.metadata?.aesKeys).toEqual({
      "https://cdn.test/encrypted": "aes",
    });
  });
  it("uses Feishu message resource endpoints and checks actual bot identity", () => {
    const message = parseFeishuMessage(
      {
        sender: { sender_type: "user", sender_id: { open_id: "u" } },
        message: {
          message_id: "m/1",
          chat_id: "c",
          chat_type: "group",
          thread_id: "thread",
          message_type: "post",
          mentions: [{ key: "@_user_1", id: { open_id: "bot" } }],
          content: JSON.stringify({
            en_us: {
              content: [
                [
                  { tag: "text", text: "@_user_1 read" },
                  { tag: "img", image_key: "img/1" },
                ],
              ],
            },
          }),
        },
      },
      "bot",
    )!;
    expect(message.text).toBe("read");
    expect(message.mentioned).toBe(true);
    expect(message.threadId).toBe("thread");
    expect(message.attachments?.[0].url).toContain(
      "messages/m%2F1/resources/img%2F1?type=image",
    );
  });
  it("extracts DingTalk rich text downloads and emits callback acknowledgements", () => {
    const message = parseDingtalkMessage({
      msgId: "m",
      senderStaffId: "u",
      conversationId: "g",
      conversationType: "2",
      msgtype: "richText",
      content: {
        richText: [
          { text: "look" },
          { type: "picture", downloadCode: "download" },
        ],
      },
      sessionWebhook: "https://reply.test/token",
    })!;
    expect(message.group).toBe(true);
    expect(message.attachments?.[0]).toMatchObject({
      kind: "image",
      url: "dingtalk-download:download",
    });
    expect(dingtalkAck({ headers: { messageId: "wire" } })).toMatchObject({
      code: 200,
      headers: { messageId: "wire" },
      data: '{"response":{"errcode":0,"errmsg":"ok"}}',
    });
  });
  it("routes MQTT JSON redirection and plain device topics", () => {
    expect(parseMqttMessage("devices/sensor/in", "hello")).toMatchObject({
      senderId: "sensor",
      text: "hello",
    });
    expect(
      parseMqttMessage(
        "devices/sensor/in",
        '{"id":"m","text":"hello","redirect_client_id":"robot"}',
      ),
    ).toMatchObject({ id: "m", conversationId: "robot" });
    expect(
      parseMqttMessage("devices/sensor/in", '{"temperature":2}'),
    ).toBeUndefined();
  });
  it("splits Unicode replies within platform byte and UTF-16 limits", () => {
    const input = "🙂中".repeat(5000);
    const utf16 = splitText(input, 1900),
      utf8 = splitUtf8(input, 18000);
    expect(utf16.join("")).toBe(input);
    expect(utf8.join("")).toBe(input);
    expect(utf16.every((chunk) => chunk.length <= 1900)).toBe(true);
    expect(utf8.every((chunk) => Buffer.byteLength(chunk) <= 18000)).toBe(true);
    expect(utf16.every((chunk) => !/[\uD800-\uDBFF]$/.test(chunk))).toBe(true);
  });
});

describe("real transport lifecycles with local platform endpoints", () => {
  it("probes QQ through authenticated READY and streams C2C frames with stable sequence", async () => {
    const { server, url } = await socketServer();
    const sent: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        if (String(input).includes("getAppAccessToken"))
          return response({ access_token: "access", expires_in: 7200 });
        if (String(input).endsWith("/gateway/bot")) return response({ url });
        sent.push(JSON.parse(init.body as string));
        return response({ id: "stream-id" });
      }),
    );
    const identifies: any[] = [];
    server.on("connection", (ws) => {
      ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }));
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString());
        if (frame.op !== 2) return;
        identifies.push(frame);
        ws.send(
          JSON.stringify({ op: 0, t: "READY", s: 1, d: { session_id: "s" } }),
        );
        ws.send(
          JSON.stringify({
            op: 0,
            t: "C2C_MESSAGE_CREATE",
            s: 2,
            d: { id: "m", author: { user_openid: "u" }, content: "hello" },
          }),
        );
      });
    });
    const bound = host();
    const adapter = createQqAdapter(
      account("qq", { app_id: "app", secret: "secret" }),
      bound,
    );
    cleanups.push(() => adapter.stop());
    await adapter.probe();
    expect(bound.receive).not.toHaveBeenCalled();
    await adapter.start();
    await until(() => bound.receive.mock.calls.length === 1);
    const message = bound.receive.mock.calls[0][0] as ChannelMessage;
    await adapter.send(message, { key: "run", text: "partial", final: false });
    await adapter.send(message, { key: "run", text: "final", final: true });
    expect(identifies).toHaveLength(2);
    expect(identifies[0].d.token).toBe("QQBot access");
    expect(sent[0]).toMatchObject({
      input_mode: "replace",
      input_state: 1,
      msg_id: "m",
      index: 0,
    });
    const finalFrame = sent.find((frame) => frame.input_state === 10);
    expect(finalFrame).toMatchObject({
      input_state: 10,
      stream_msg_id: "stream-id",
      msg_seq: sent[0].msg_seq,
      content_raw: "\nfinal\n",
    });
    expect(finalFrame.index).toBeGreaterThan(0);
    await adapter.stop();
  });
  it("connects DingTalk Stream, ACKs ping/callback and downloads authenticated media", async () => {
    const { server, url } = await socketServer();
    const acknowledgements: any[] = [];
    let connections = 0;
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) => {
        const path = String(input);
        requests.push(path);
        if (path.endsWith("/oauth2/accessToken"))
          return response({ accessToken: "access", expireIn: 7200 });
        if (path.endsWith("/gateway/connections/open"))
          return response({ endpoint: url, ticket: "ticket" });
        if (path.endsWith("/robot/messageFiles/download"))
          return response({ downloadUrl: "https://download.test/file" });
        if (path === "https://download.test/file")
          return new Response(new Uint8Array([65, 66]));
        return response({ errcode: 0 });
      }),
    );
    server.on("connection", (ws, request) => {
      expect(request.url).toContain("ticket=ticket");
      if (++connections === 1) return; // Probe opens and closes without accepting callback data.
      ws.on("message", (raw) =>
        acknowledgements.push(JSON.parse(raw.toString())),
      );
      ws.send(
        JSON.stringify({
          type: "SYSTEM",
          headers: { topic: "ping", messageId: "ping" },
          data: "ping-data",
        }),
      );
      ws.send(
        JSON.stringify({
          type: "CALLBACK",
          headers: {
            topic: "/v1.0/im/bot/messages/get",
            messageId: "callback",
          },
          data: JSON.stringify({
            msgId: "m",
            senderStaffId: "u",
            conversationId: "c",
            conversationType: "1",
            msgtype: "picture",
            content: { downloadCode: "file-code" },
            sessionWebhook: "https://reply.test",
          }),
        }),
      );
    });
    const bound = host();
    const adapter = createDingtalkAdapter(
      account("dingtalk", { client_id: "app", client_secret: "secret" }),
      bound,
    );
    cleanups.push(() => adapter.stop());
    await adapter.probe();
    await adapter.start();
    await until(
      () =>
        bound.receive.mock.calls.length === 1 && acknowledgements.length === 2,
    );
    const message = bound.receive.mock.calls[0][0] as ChannelMessage;
    expect(message.attachments?.[0].data).toEqual(new Uint8Array([65, 66]));
    expect(message.attachments?.[0].url).toBeUndefined();
    expect(
      acknowledgements.find((frame) => frame.headers.messageId === "ping").data,
    ).toBe("ping-data");
    expect(
      acknowledgements.find((frame) => frame.headers.messageId === "callback")
        .data,
    ).toContain('"errcode":0');
    await adapter.send(message, { text: "answer", final: true });
    expect(requests).toContain("https://reply.test");
    await adapter.stop();
  });
  it("authenticates WeCom, receives a callback, streams a reply, and closes on stop", async () => {
    const { server, url } = await socketServer();
    const frames: any[] = [];
    let peer: WebSocket | undefined;
    server.on("connection", (ws) => {
      peer = ws;
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString());
        frames.push(frame);
        ws.send(
          JSON.stringify({ headers: frame.headers, errcode: 0, body: {} }),
        );
        if (frame.cmd === "aibot_subscribe")
          ws.send(
            JSON.stringify({
              cmd: "aibot_msg_callback",
              headers: { req_id: "incoming" },
              body: {
                msgid: "m",
                from: { userid: "u" },
                chattype: "single",
                msgtype: "text",
                text: { content: "hello" },
              },
            }),
          );
      });
    });
    const bound = host();
    const adapter = createWecomAdapter(
      account("wecom", { bot_id: "bot", secret: "secret", websocket_url: url }),
      bound,
    );
    cleanups.push(() => adapter.stop());
    await adapter.start();
    await until(() => bound.receive.mock.calls.length === 1);
    await adapter.send(bound.receive.mock.calls[0][0] as ChannelMessage, {
      key: "run",
      text: "answer",
      final: true,
    });
    expect(
      frames.find((frame) => frame.cmd === "aibot_subscribe").body,
    ).toMatchObject({ bot_id: "bot", secret: "secret" });
    expect(
      frames.find((frame) => frame.cmd === "aibot_respond_msg").body.stream,
    ).toMatchObject({ content: "answer", finish: true });
    await adapter.stop();
    await until(() => peer?.readyState === 3);
    expect(bound.receive).toHaveBeenCalledTimes(1);
  });
  it("identifies Discord and edits the same reply while blocking disallowed channels", async () => {
    const { server, url } = await socketServer();
    const requests: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        const path = String(input);
        requests.push({ url: path, init });
        if (path.endsWith("/users/@me"))
          return response({ id: "bot", bot: true });
        if (path.endsWith("/gateway/bot")) return response({ url });
        return response({ id: "sent" });
      }),
    );
    let identified = false;
    server.on("connection", (ws) => {
      ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }));
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString());
        if (frame.op !== 2) return;
        identified = frame.d.token === "token";
        ws.send(
          JSON.stringify({
            op: 0,
            t: "READY",
            s: 1,
            d: { session_id: "session" },
          }),
        );
        for (const channel_id of ["denied", "allowed"])
          ws.send(
            JSON.stringify({
              op: 0,
              t: "MESSAGE_CREATE",
              s: 2,
              d: {
                id: channel_id,
                channel_id,
                guild_id: "guild",
                author: { id: "user" },
                mentions: [{ id: "bot" }],
                content: "<@bot> hello",
              },
            }),
          );
      });
    });
    const bound = host();
    const adapter = createDiscordAdapter(
      account("discord", {
        bot_token: "token",
        allow_all_channels: false,
        allowed_channel_ids: ["allowed"],
      }),
      bound,
    );
    cleanups.push(() => adapter.stop());
    await adapter.start();
    await until(() => bound.receive.mock.calls.length === 1);
    expect(identified).toBe(true);
    const message = bound.receive.mock.calls[0][0] as ChannelMessage;
    expect(message.conversationId).toBe("allowed");
    await adapter.send(message, { key: "run", text: "partial", final: false });
    await adapter.send(message, { key: "run", text: "complete", final: true });
    expect(
      requests.filter((request) => request.url.endsWith("/messages")),
    ).toHaveLength(1);
    expect(
      requests.find((request) => request.url.endsWith("/messages/sent"))?.init
        ?.method,
    ).toBe("PATCH");
    await adapter.stop();
    expect(bound.receive).toHaveBeenCalledTimes(1);
  });
  it("long-polls Telegram without blocking startup and aborts polling at stop", async () => {
    let pollingSignal: AbortSignal | undefined;
    let polls = 0;
    const sent: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        const path = String(input);
        if (path.endsWith("/getMe"))
          return response({ ok: true, result: { id: 1, username: "yomni" } });
        if (path.endsWith("/deleteWebhook"))
          return response({ ok: true, result: true });
        if (path.endsWith("/getUpdates")) {
          if (++polls === 1)
            return response({
              ok: true,
              result: [
                {
                  update_id: 2,
                  message: {
                    message_id: 3,
                    chat: { id: 4, type: "private" },
                    from: { id: 5 },
                    text: "hello",
                  },
                },
              ],
            });
          pollingSignal = init.signal;
          return new Promise((_resolve, reject) =>
            init.signal.addEventListener(
              "abort",
              () => reject(new Error("aborted")),
              { once: true },
            ),
          );
        }
        sent.push({ path, init });
        return response({ ok: true, result: { message_id: 30 } });
      }),
    );
    const bound = host();
    const adapter = createTelegramAdapter(
      account("telegram", { bot_token: "token" }),
      bound,
    );
    cleanups.push(() => adapter.stop());
    await adapter.start();
    await until(
      () => bound.receive.mock.calls.length === 1 && Boolean(pollingSignal),
    );
    const message = bound.receive.mock.calls[0][0] as ChannelMessage;
    await adapter.send(message, { key: "run", text: "partial", final: false });
    await adapter.send(message, {
      key: "run",
      text: "final",
      final: true,
      attachments: [
        { name: "a.txt", data: new Uint8Array([65]), kind: "file" },
      ],
    });
    expect(sent.map((value) => value.path.split("/").at(-1))).toEqual([
      "sendMessage",
      "editMessageText",
      "sendDocument",
    ]);
    expect(sent[2].init.body).toBeInstanceOf(FormData);
    await adapter.stop();
    expect(pollingSignal!.aborted).toBe(true);
    expect(bound.receive).toHaveBeenCalledTimes(1);
  });
  it("connects MQTT, confirms subscription, receives device data and publishes its reply", async () => {
    const sockets = new Set<Socket>();
    const outbound: { topic: string; text: string }[] = [];
    const credentials: { username: string; password: string }[] = [];
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      let buffer = Buffer.alloc(0);
      socket.on("data", (data) => {
        buffer = Buffer.concat([buffer, data]);
        while (buffer.length >= 2) {
          let length = 0,
            multiplier = 1,
            position = 1,
            digit = 0;
          do {
            if (position >= buffer.length) return;
            digit = buffer[position++];
            length += (digit & 127) * multiplier;
            multiplier *= 128;
          } while (digit & 128);
          if (buffer.length < position + length) return;
          const command = buffer[0] >> 4;
          const payload = buffer.subarray(position, position + length);
          buffer = buffer.subarray(position + length);
          if (command === 1) {
            expect(payload[7] & 0xc0).toBe(0xc0);
            let offset = 10;
            const readString = () => {
              const size = payload.readUInt16BE(offset);
              offset += 2;
              const value = payload.subarray(offset, offset + size).toString();
              offset += size;
              return value;
            };
            readString();
            credentials.push({
              username: readString(),
              password: readString(),
            });
            socket.write(Buffer.from([0x20, 2, 0, 0]));
          }
          if (command === 8) {
            socket.write(Buffer.from([0x90, 3, payload[0], payload[1], 0]));
            const topic = Buffer.from("devices/robot/in"),
              text = Buffer.from('{"id":"incoming","text":"hello"}');
            socket.write(
              Buffer.concat([
                Buffer.from([
                  0x30,
                  2 + topic.length + text.length,
                  0,
                  topic.length,
                ]),
                topic,
                text,
              ]),
            );
          }
          if (command === 3) {
            const size = payload.readUInt16BE(0);
            outbound.push({
              topic: payload.subarray(2, 2 + size).toString(),
              text: payload.subarray(2 + size).toString(),
            });
          }
          if (command === 14) socket.end();
        }
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanups.push(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const port = (server.address() as { port: number }).port;
    const bound = host();
    const adapter = createMqttAdapter(
      account("mqtt", {
        host: "127.0.0.1",
        port,
        transport: "mqtt",
        tls_enabled: false,
        qos: 0,
        username: "user",
        password: " secret ",
      }),
      bound,
    );
    cleanups.push(() => adapter.stop());
    await adapter.probe();
    await adapter.start();
    await until(() => bound.receive.mock.calls.length === 1);
    await adapter.send(bound.receive.mock.calls[0][0] as ChannelMessage, {
      text: "answer",
      final: true,
    });
    await until(() => outbound.length === 1);
    expect(outbound[0]).toEqual({ topic: "devices/robot/out", text: "answer" });
    expect(credentials).toEqual([
      { username: "user", password: " secret " },
      { username: "user", password: " secret " },
    ]);
    await adapter.stop();
    expect(bound.receive).toHaveBeenCalledTimes(1);
  });
});

describe("binding and credential validation", () => {
  it("rejects an MQTT password without a username immediately instead of waiting for a lost synchronous CONNECT error", async () => {
    const adapter = createMqttAdapter(
      account("mqtt", {
        host: "127.0.0.1",
        transport: "mqtt",
        tls_enabled: false,
        password: "secret",
      }),
      host(),
    );
    cleanups.push(() => adapter.stop());
    await expect(adapter.probe()).rejects.toThrow("broker username");
    await expect(adapter.start()).rejects.toThrow("broker username");
  });
  it("consumes QQ one-time QR credentials and forgets the completed task", async () => {
    let key = Buffer.alloc(0);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        if (String(input).endsWith("create_bind_task")) {
          key = Buffer.from(JSON.parse(init.body as string).key, "base64");
          return response({ retcode: 0, data: { task_id: "task" } });
        }
        const nonce = randomBytes(12),
          cipher = createCipheriv("aes-256-gcm", key, nonce);
        const secret = Buffer.concat([
          nonce,
          cipher.update("saved-secret"),
          cipher.final(),
          cipher.getAuthTag(),
        ]).toString("base64");
        return response({
          retcode: 0,
          data: { status: 2, bot_appid: "app", bot_encrypt_secret: secret },
        });
      }),
    );
    const adapter = createQqAdapter(account("qq"), host());
    cleanups.push(() => adapter.stop());
    const begin = await adapter.setup!({ action: "begin" });
    expect(begin.qrUrl).toContain("task_id=task");
    expect(JSON.stringify(begin)).not.toContain(key.toString("base64"));
    const finish = await adapter.setup!({ action: "poll", token: begin.token });
    expect(finish).toMatchObject({
      status: "success",
      fields: { app_id: "app", secret: "saved-secret" },
    });
    expect(
      (await adapter.setup!({ action: "poll", token: begin.token })).status,
    ).toBe("expired");
  });
  it("registers DingTalk device flow and returns credentials only after platform success", async () => {
    const bodies: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        bodies.push(JSON.parse(init.body as string));
        const path = String(input).split("/").at(-1);
        return response(
          path === "init"
            ? { errcode: 0, nonce: "nonce" }
            : path === "begin"
              ? {
                  errcode: 0,
                  device_code: "device-secret",
                  user_code: "CODE",
                  verification_uri_complete: "https://setup.test",
                  expires_in: 60,
                }
              : {
                  errcode: 0,
                  status: "SUCCESS",
                  client_id: "app",
                  client_secret: "secret",
                },
        );
      }),
    );
    const adapter = createDingtalkAdapter(account("dingtalk"), host());
    cleanups.push(() => adapter.stop());
    const start = await adapter.setup!({ action: "begin" });
    expect(JSON.stringify(start)).not.toContain("device-secret");
    expect(
      await adapter.setup!({ action: "poll", token: start.token }),
    ).toMatchObject({
      status: "success",
      fields: { client_id: "app", client_secret: "secret" },
    });
    expect(bodies.at(-1)).toEqual({ device_code: "device-secret" });
  });
  it("rejects platform token failures instead of reporting successful probes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({ ok: false, error_code: 401, description: "Unauthorized" }),
      ),
    );
    const telegram = createTelegramAdapter(
      account("telegram", { bot_token: "invalid" }),
      host(),
    );
    cleanups.push(() => telegram.stop());
    await expect(telegram.probe()).rejects.toThrow("Telegram rejected");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ code: 10003 })),
    );
    const feishu = createFeishuAdapter(
      account("feishu", { app_id: "app", app_secret: "invalid" }),
      host(),
    );
    cleanups.push(() => feishu.stop());
    await expect(feishu.probe()).rejects.toThrow("platform rejected");
  });
});
