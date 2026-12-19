/**
 * Behavior cases adapted from octop-gateway 1.0.0 tests/channels/test_feishu.py,
 * test_dingtalk.py, test_wecom.py, test_send_local_media.py and test_typing_indicator.py.
 * MIT License — Copyright (c) 2026 Octop
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import {
  createFeishuAdapter,
  parseFeishuMessage,
} from "../../src/adapters/feishu";
import {
  createDingtalkAdapter,
  parseDingtalkMessage,
} from "../../src/adapters/dingtalk";
import {
  createWecomAdapter,
  parseWecomMessage,
} from "../../src/adapters/wecom";
import type {
  ChannelAccount,
  ChannelAdapter,
  ChannelKind,
  ChannelMessage,
} from "../../src/types";
import { ChannelRuntime } from "../../src/runtime";
import { ChannelStore } from "../../src/store";

const sdk = vi.hoisted(() => ({ lark: [] as any[], wecom: [] as any[] }));
vi.mock("@larksuiteoapi/node-sdk", () => ({
  Domain: { Feishu: "feishu", Lark: "lark" },
  LoggerLevel: { fatal: 0 },
  EventDispatcher: class {
    handlers: any;
    register(handlers: any) {
      this.handlers = handlers;
      return this;
    }
  },
  WSClient: class {
    dispatcher: any;
    close = vi.fn();
    constructor(readonly options: any) {
      sdk.lark.push(this);
    }
    async start({ eventDispatcher }: any) {
      this.dispatcher = eventDispatcher;
      this.options.onReady?.();
    }
  },
}));
vi.mock("@wecom/aibot-node-sdk", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    WSClient: class extends EventEmitter {
      replyStream = vi.fn(async () => {});
      sendMessage = vi.fn(async () => {});
      replyMedia = vi.fn(async () => {});
      sendMediaMessage = vi.fn(async () => {});
      uploadMedia = vi.fn(async () => ({ media_id: "MEDIA_123" }));
      downloadFile = vi.fn(async () => ({
        buffer: Buffer.from("%PDF-decrypted"),
        filename: "paper.pdf",
      }));
      connect() {
        this.emit("authenticated");
      }
      disconnect = vi.fn();
      constructor(readonly options: any) {
        super();
        sdk.wecom.push(this);
      }
    },
  };
});

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sdk.lark.length = 0;
  sdk.wecom.length = 0;
});
const account = (
  kind: ChannelKind,
  fields: Record<string, unknown> = {},
): ChannelAccount => ({
  id: "enterprise",
  kind,
  name: kind,
  enabled: true,
  projectId: "project",
  fields: {
    app_id: "app",
    app_secret: "secret",
    client_id: "app",
    client_secret: "secret",
    bot_id: "bot",
    secret: "secret",
    ...fields,
  },
  selection: { profileId: "test", model: "test", reasoningEffort: "medium" },
  responseMode: "stream",
  showThinking: false,
  showToolHints: true,
});
const host = () => ({
  signal: new AbortController().signal,
  receive: vi.fn(async (_message: ChannelMessage) => {}),
  status: vi.fn(),
});
const message = (patch: Partial<ChannelMessage> = {}): ChannelMessage => ({
  id: "om_message",
  conversationId: "oc_chat",
  senderId: "user",
  text: "hello",
  group: false,
  mentioned: true,
  ...patch,
});
const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
function http(
  handler?: (
    url: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  const requests: { url: string; init?: RequestInit; body?: any }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init?: RequestInit) => {
      const url = String(input);
      requests.push({
        url,
        init,
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      const handled = await handler?.(url, init);
      if (handled) return handled;
      if (url.includes("tenant_access_token"))
        return response({
          code: 0,
          tenant_access_token: "tenant-token",
          expire: 7200,
        });
      if (url.includes("/bot/v3/info"))
        return response({ code: 0, bot: { open_id: "bot" } });
      if (url.includes("/oauth2/accessToken"))
        return response({ accessToken: "dingtalk-token", expireIn: 7200 });
      if (url.includes("/media/upload"))
        return response({ errcode: 0, media_id: "MEDIA_123" });
      if (url.includes("/im/v1/images"))
        return response({ code: 0, data: { image_key: "img_uploaded" } });
      if (url.includes("/im/v1/files"))
        return response({ code: 0, data: { file_key: "file_uploaded" } });
      if (url.includes("dingtalk.com"))
        return response({ processQueryKey: "sent" });
      return response({ code: 0, data: { message_id: "sent" } });
    }),
  );
  return requests;
}
function feishuEvent(
  type = "text",
  content: unknown = { text: "hello feishu" },
  patch: Record<string, unknown> = {},
  sender: Record<string, unknown> = {},
) {
  return {
    event: {
      sender: {
        sender_type: "user",
        sender_id: { open_id: "ou_user" },
        ...sender,
      },
      message: {
        message_id: "om_message",
        chat_id: "oc_chat",
        chat_type: "p2p",
        message_type: type,
        content: JSON.stringify(content),
        ...patch,
      },
    },
  };
}
async function started(adapter: ChannelAdapter) {
  cleanup.push(() => adapter.stop());
  await adapter.start();
  return adapter;
}

describe("Octop enterprise parity", () => {
  // Reference: test_typing_indicator.py/TestNoOpTypingChannels.test_{dingtalk,feishu,wecom}_typing_is_noop.
  it.each(["dingtalk", "feishu", "wecom"] as const)(
    "runs without an optional native typing API: %s",
    async (kind) => {
      const directory = await mkdtemp(join(tmpdir(), "yomni-enterprise-typing-"));
      cleanup.push(() => rm(directory, { recursive: true, force: true }));
      const store = new ChannelStore(join(directory, "channels.json"), {
        protect: async (text) => text,
        unprotect: async (text) => text,
      });
      await store.initialize();
      const saved = await store.save(account(kind));
      const sent: unknown[] = [];
      const start = vi.fn(async () => ({ runId: "run" }));
      const runtime = new ChannelRuntime(
        store,
        {
          projects: async () => [],
          options: async () => ({ models: [] }),
          create: async () => "session",
          start,
          snapshot: async () => ({
            runId: "run",
            status: "completed",
            text: "Reply",
          }),
          stop: async () => {},
          respond: async () => {},
        },
        {
          [kind]: (_account: unknown, bound: ReturnType<typeof host>) => ({
            start: async () => bound.status("connected"),
            stop: async () => {},
            probe: async () => {},
            send: async (_message: unknown, reply: unknown) => {
              sent.push(reply);
            },
          }),
        } as any,
        new AbortController().signal,
      );
      cleanup.push(() => runtime.shutdown());
      await runtime.initialize();
      await runtime.receive(saved, message());
      await runtime.drain();
      expect(start).toHaveBeenCalledTimes(1);
      expect(sent).toEqual([
        { key: "run", text: "Reply", final: true, attachments: undefined },
      ]);
    },
  );
  describe("Feishu", () => {
    // Reference: TestFeishuChannelUnit.test_parse_inbound_text/group/thread functions.
    it.each([
      ["text", {}, false, true, undefined],
      ["group", { chat_type: "group" }, true, false, undefined],
      [
        "thread",
        { chat_type: "group", thread_id: "omt_topic" },
        true,
        false,
        "omt_topic",
      ],
      [
        "mention",
        { chat_type: "group", mentions: [{ key: "@_user_1", open_id: "bot" }] },
        true,
        true,
        undefined,
      ],
    ] as const)(
      "normalizes text routes: %s",
      (_name, patch, group, mentioned, threadId) => {
        const parsed = parseFeishuMessage(
          feishuEvent(
            "text",
            { text: "@_user_1 please help\nsecond line" },
            patch,
          ),
          "bot",
        )!;
        expect(parsed).toMatchObject({
          id: "om_message",
          conversationId: "oc_chat",
          senderId: "ou_user",
          group,
          mentioned,
        });
        expect(parsed.threadId).toBe(threadId);
        expect(parsed.text).toContain("please help\nsecond line");
        if (mentioned && group) expect(parsed.text).not.toContain("@_user_1");
      },
    );
    // Reference: TestFeishuChannelUnit.test_parse_inbound_sticker/post_with_emotion_and_image.
    it("retains sticker identity", () => {
      expect(
        parseFeishuMessage(
          feishuEvent("sticker", { file_key: "sticker_abc" }),
          "bot",
        )?.text,
      ).toBe("[Sticker: sticker_abc]");
    });
    it("retains rich post emotion, title and embedded media", () => {
      const parsed = parseFeishuMessage(
        feishuEvent("post", {
          title: "Context",
          content: [
            [
              { tag: "emotion", emoji_type: "SMILE" },
              { tag: "text", text: " hi" },
              { tag: "img", image_key: "img_post" },
              { tag: "media", file_key: "file_post", file_name: "clip.mp4" },
            ],
          ],
        }),
        "bot",
      )!;
      expect(parsed.text).toContain("Context");
      expect(parsed.text).toContain("[SMILE]");
      expect(parsed.text).toContain("hi");
      expect(parsed.attachments).toEqual([
        expect.objectContaining({
          kind: "image",
          url: expect.stringContaining("img_post?type=image"),
        }),
        expect.objectContaining({
          kind: "file",
          name: "clip.mp4",
          url: expect.stringContaining("file_post?type=file"),
        }),
      ]);
    });
    // Reference: TestFeishuChannelExtendedUnit.test_parse_content_parts_{image,file}/build_resource_url.
    it.each([
      ["image", { image_key: "img/key" }, "image", "image.png"],
      [
        "file",
        { file_key: "file key", file_name: "doc.pdf" },
        "file",
        "doc.pdf",
      ],
    ] as const)(
      "builds authenticated escaped resource URLs: %s",
      (type, content, kind, name) => {
        const parsed = parseFeishuMessage(
          feishuEvent(type, content, { message_id: "om/message" }),
          "bot",
        )!;
        expect(parsed.attachments).toEqual([
          expect.objectContaining({
            kind,
            name,
            url: `https://open.feishu.cn/open-apis/im/v1/messages/om%2Fmessage/resources/${type === "image" ? "img%2Fkey" : "file%20key"}?type=${type}`,
          }),
        ]);
      },
    );
    it("ignores bot callbacks and malformed content", () => {
      expect(
        parseFeishuMessage(
          feishuEvent("text", { text: "bot" }, {}, { sender_type: "bot" }),
          "bot",
        ),
      ).toBeUndefined();
      expect(
        parseFeishuMessage(
          feishuEvent("text", {}, { content: "broken-json" }),
          "bot",
        ),
      ).toBeUndefined();
    });
    // Reference: Integration token/bot/start-stop; ExtendedUnit callback/session lifecycle.
    it.each(["feishu", "lark"])(
      "authenticates and receives SDK events with lifecycle cleanup: %s",
      async (platform) => {
        const requests = http((url) =>
          url.includes("/resources/") ? new Response("image-bytes") : undefined,
        );
        const bound = host();
        const adapter = await started(
          createFeishuAdapter(account("feishu", { platform }), bound),
        );
        const client = sdk.lark[0];
        expect(client.options).toMatchObject({
          appId: "app",
          appSecret: "secret",
          domain: platform,
        });
        expect(bound.status).toHaveBeenCalledWith("connected");
        await client.dispatcher.handlers["im.message.receive_v1"](
          feishuEvent(),
        );
        await client.dispatcher.handlers["im.message.receive_v1"](
          feishuEvent("image", { image_key: "image" }),
        );
        await vi.waitFor(() => expect(bound.receive).toHaveBeenCalledTimes(2));
        expect(bound.receive.mock.calls[0][0]).toMatchObject({
          id: "om_message",
          conversationId: "oc_chat",
          senderId: "ou_user",
          text: "hello feishu",
        });
        expect(bound.receive.mock.calls[1][0]).toMatchObject({
          conversationId: "oc_chat",
          senderId: "ou_user",
          attachments: [
            { kind: "image", data: new TextEncoder().encode("image-bytes") },
          ],
        });
        const resource = requests.find(({ url }) =>
          url.includes("/resources/"),
        )!;
        expect(new Headers(resource.init?.headers).get("Authorization")).toBe(
          "Bearer tenant-token",
        );
        expect(resource.url).toContain(
          platform === "lark" ? "open.larksuite.com" : "open.feishu.cn",
        );
        client.options.onReconnecting();
        expect(bound.status).toHaveBeenLastCalledWith("connecting");
        client.options.onReconnected();
        expect(bound.status).toHaveBeenLastCalledWith("connected");
        await adapter.stop();
        expect(client.close).toHaveBeenCalledWith({ force: true });
        await client.dispatcher.handlers["im.message.receive_v1"](
          feishuEvent(),
        );
        expect(bound.receive).toHaveBeenCalledTimes(2);
      },
    );
    // Reference: TestFeishuChannelUnit.test_deliver_uses_reply_api_inside_thread.
    it("replies inside the original thread and edits streaming posts", async () => {
      const requests = http();
      const adapter = createFeishuAdapter(account("feishu"), host());
      cleanup.push(() => adapter.stop());
      const inbound = message({ threadId: "omt_topic" });
      await adapter.send(inbound, {
        key: "run",
        text: "partial",
        final: false,
      });
      await adapter.send(inbound, { key: "run", text: "final", final: true });
      const sends = requests.filter(({ url }) =>
        url.includes("/im/v1/messages"),
      );
      expect(sends).toHaveLength(2);
      expect(sends[0]).toMatchObject({
        url: expect.stringContaining("/om_message/reply"),
        body: { msg_type: "post", reply_in_thread: true },
      });
      expect(sends[1].init?.method).toBe("PATCH");
      expect(JSON.parse(sends[1].body.content).en_us.content[0][0]).toEqual({
        tag: "md",
        text: "final",
      });
      expect(
        requests.filter(({ url }) => url.includes("tenant_access_token")),
      ).toHaveLength(1);
    });
    // Reference: TestFeishuChannelUnit.test_deliver_falls_back_to_chat_send_when_reply_fails.
    it("falls back to the concrete chat after an unavailable source reply", async () => {
      const requests = http((url) =>
        url.endsWith("/reply")
          ? response({ code: 230002, msg: "message not found" })
          : undefined,
      );
      const adapter = createFeishuAdapter(account("feishu"), host());
      cleanup.push(() => adapter.stop());
      await adapter.send(message({ threadId: "omt_topic" }), {
        text: "hello",
        final: true,
      });
      const sent = requests.filter(({ url }) =>
        url.includes("/im/v1/messages"),
      );
      expect(sent).toHaveLength(2);
      expect(sent[1]).toMatchObject({
        url: expect.stringContaining("?receive_id_type=chat_id"),
        body: { receive_id: "oc_chat", msg_type: "post" },
      });
    });
    it("does not duplicate a reply when its delivery is unconfirmed", async () => {
      const requests = http((url) =>
        url.endsWith("/reply") ? response({}, 503) : undefined,
      );
      const adapter = createFeishuAdapter(account("feishu"), host());
      cleanup.push(() => adapter.stop());
      await expect(
        adapter.send(message(), { text: "hello", final: true }),
      ).rejects.toThrow();
      expect(
        requests.filter(({ url }) => url.includes("/im/v1/messages")),
      ).toHaveLength(1);
    });
    // Reference: sparse/thread push subjects and TestFeishuLocalImage local upload.
    it("uploads native local image bytes and routes proactive messages to their chat", async () => {
      const requests = http();
      const adapter = createFeishuAdapter(account("feishu"), host());
      cleanup.push(() => adapter.stop());
      await adapter.send(message({ id: "", threadId: "omt_topic" }), {
        text: "cron hello",
        final: true,
      });
      await adapter.send(message({ id: "", threadId: "omt_topic" }), {
        text: "",
        final: true,
        attachments: [
          {
            kind: "image",
            name: "image.png",
            mimeType: "image/png",
            data: new TextEncoder().encode("FEISHUBYTES"),
          },
        ],
      });
      const uploaded = requests.find(({ url }) => url.endsWith("/images"))!;
      const file = (uploaded.init?.body as FormData).get("image") as File;
      expect(await file.text()).toBe("FEISHUBYTES");
      expect(file.type).toBe("image/png");
      const proactiveText = requests.find(
        ({ url, body }) =>
          url.includes("?receive_id_type=chat_id") && body.msg_type === "post",
      );
      expect(proactiveText?.body).toMatchObject({
        receive_id: "oc_chat",
        msg_type: "post",
      });
      expect(
        JSON.parse(proactiveText!.body.content).en_us.content[0][0],
      ).toEqual({ tag: "md", text: "cron hello" });
      const sent = requests.find(
        ({ url, body }) =>
          url.includes("?receive_id_type=chat_id") && body.msg_type === "image",
      );
      expect(sent?.body).toMatchObject({
        receive_id: "oc_chat",
        msg_type: "image",
      });
      expect(JSON.parse(sent!.body.content)).toEqual({
        image_key: "img_uploaded",
      });
    });
  });

  describe("DingTalk", () => {
    // Reference: TestDingTalkChannelUnit.test_parse_inbound_text/with_webhook/picture.
    it.each(["text", "picture"])(
      "normalizes platform callbacks and preserves ephemeral webhook: %s",
      (type) => {
        const parsed = parseDingtalkMessage({
          msgId: "mid",
          senderStaffId: "staff_001",
          senderNick: "Alice",
          conversationId: "conv",
          conversationType: "1",
          msgtype: type,
          text: { content: "hello dingtalk" },
          content: { downloadCode: "download" },
          sessionWebhook: "https://session.test/webhook",
        })!;
        expect(parsed).toMatchObject({
          id: "mid",
          senderId: "staff_001",
          senderName: "Alice",
          conversationId: "conv",
          group: false,
          mentioned: true,
          metadata: { webhook: "https://session.test/webhook" },
        });
        if (type === "picture")
          expect(parsed.attachments?.[0]).toMatchObject({
            kind: "image",
            url: "dingtalk-download:download",
          });
        else expect(parsed.text).toBe("hello dingtalk");
      },
    );
    // Reference: TestDingTalkChannelUnit.test_fetch_remote_media_uses_http_url_directly.
    it("downloads an HTTP attachment directly without treating it as a download code", async () => {
      const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(server, "listening");
      cleanup.push(async () => {
        for (const socket of server.clients) socket.terminate();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      });
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing fixture port");
      server.on("connection", (socket) =>
        socket.send(
          JSON.stringify({
            type: "CALLBACK",
            headers: { topic: "/v1.0/im/bot/messages/get", messageId: "wire" },
            data: JSON.stringify({
              msgId: "m",
              senderStaffId: "staff",
              conversationId: "chat",
              conversationType: "1",
              msgtype: "picture",
              content: { downloadCode: "https://cdn.test/photo.jpg" },
            }),
          }),
        ),
      );
      const requests = http((url) => {
        if (url.endsWith("/gateway/connections/open"))
          return response({
            endpoint: `ws://127.0.0.1:${address.port}`,
            ticket: "ticket",
          });
        if (url === "https://cdn.test/photo.jpg")
          return new Response("JPEG-BYTES", {
            headers: { "content-type": "image/jpeg" },
          });
        if (url.endsWith("/messageFiles/download"))
          throw new Error("Direct URL must not be resolved as a download code");
      });
      const bound = host();
      await started(createDingtalkAdapter(account("dingtalk"), bound));
      await vi.waitFor(() => expect(bound.receive).toHaveBeenCalledTimes(1));
      expect(bound.receive.mock.calls[0][0].attachments?.[0]).toMatchObject({
        kind: "image",
        data: new TextEncoder().encode("JPEG-BYTES"),
      });
      expect(
        requests.filter(({ url }) => url === "https://cdn.test/photo.jpg"),
      ).toHaveLength(1);
      expect(
        requests.some(({ url }) => url.endsWith("/messageFiles/download")),
      ).toBe(false);
    });
    // Reference: TestDingTalkChannelUnit.test_session_webhook_sends_markdown/uses_text_for_long_messages.
    it.each([3500, 3501])(
      "selects webhook markdown or text at the platform boundary: %i",
      async (length) => {
        const requests = http();
        const adapter = createDingtalkAdapter(account("dingtalk"), host());
        cleanup.push(() => adapter.stop());
        const text = "x".repeat(length);
        await adapter.send(
          message({ metadata: { webhook: "https://session.test/webhook" } }),
          { text, final: true },
        );
        expect(requests).toHaveLength(1);
        expect(requests[0].body).toEqual(
          length <= 3500
            ? { msgtype: "markdown", markdown: { title: "Yomni", text } }
            : { msgtype: "text", text: { content: text } },
        );
      },
    );
    // Reference: direct file OpenAPI even with session webhook; TestDingTalkLocalImage.
    it.each(["file", "image"] as const)(
      "uploads local bytes with OpenAPI despite a session webhook: %s",
      async (kind) => {
        const requests = http();
        const adapter = createDingtalkAdapter(
          account("dingtalk", { robot_code: "robot_001" }),
          host(),
        );
        cleanup.push(() => adapter.stop());
        await adapter.send(
          message({
            senderId: "staff",
            metadata: { webhook: "https://session.test/webhook" },
          }),
          {
            text: "",
            final: true,
            attachments: [
              {
                kind,
                name: kind === "image" ? "image.png" : "paper.pdf",
                data: new TextEncoder().encode("LOCAL-BYTES"),
              },
            ],
          },
        );
        const uploaded = requests.find(({ url }) =>
          url.includes("/media/upload"),
        )!;
        expect(uploaded.url).toContain("access_token=dingtalk-token");
        expect(
          requests.find(({ url }) => url.includes("/oauth2/accessToken"))?.body,
        ).toEqual({ appKey: "app", appSecret: "secret" });
        expect(
          await ((uploaded.init?.body as FormData).get("media") as File).text(),
        ).toBe("LOCAL-BYTES");
        const sent = requests.find(({ url }) =>
          url.endsWith("/oToMessages/batchSend"),
        )!;
        expect(sent.body).toMatchObject({
          robotCode: "robot_001",
          userIds: ["staff"],
          msgKey: kind === "image" ? "sampleImageMsg" : "sampleFile",
        });
        expect(JSON.parse(sent.body.msgParam)).toEqual(
          kind === "image"
            ? { photoURL: "MEDIA_123" }
            : { mediaId: "MEDIA_123", fileName: "paper.pdf", fileType: "pdf" },
        );
        expect(requests.some(({ url }) => url.includes("session.test"))).toBe(
          false,
        );
      },
    );
  });

  describe("WeCom", () => {
    // Reference: TestWeComChannelUnit text/chat-id/media/mixed parsing.
    it.each(["text", "image", "file", "mixed"])(
      "preserves platform content and encryption metadata: %s",
      (type) => {
        const parsed = parseWecomMessage({
          headers: { req_id: "request" },
          body: {
            msgid: "msg",
            msgtype: type,
            from: { userid: "user" },
            chattype: "group",
            chatid: "chat",
            response_url: "https://response.test",
            text: { content: "hello" },
            image: { url: "https://cdn.test/image", aeskey: "key" },
            file: {
              url: "https://cdn.test/file",
              file_name: "report.pdf",
              aes_key: "key",
            },
            mixed: {
              msg_item: [
                { msgtype: "text", text: { content: "look" } },
                {
                  msgtype: "image",
                  image: { url: "https://cdn.test/image", aeskey: "key" },
                },
              ],
            },
          },
        })!;
        expect(parsed).toMatchObject({
          id: "msg",
          conversationId: "chat",
          senderId: "user",
          group: true,
          metadata: { responseUrl: "https://response.test" },
        });
        if (type === "text") expect(parsed.text).toBe("hello");
        else {
          expect(parsed.attachments).toHaveLength(1);
          expect(parsed.metadata?.aesKeys).toEqual({
            [`https://cdn.test/${type === "file" ? "file" : "image"}`]: "key",
          });
        }
        if (type === "file")
          expect(parsed.attachments?.[0].name).toBe("report.pdf");
        if (type === "mixed") expect(parsed.text).toBe("look");
      },
    );
    it("routes direct senders and rejects empty malformed transport frames", () => {
      expect(
        parseWecomMessage({
          body: {
            msgid: "id",
            msgtype: "text",
            text: { content: "hello" },
            from: { userid: "user" },
          },
        }),
      ).toMatchObject({ conversationId: "user", group: false, text: "hello" });
      expect(parseWecomMessage({})).toBeUndefined();
    });
    // Reference: TestWeComChannelUnit.test_persist_media_downloads_and_decrypts_with_aeskey.
    it("decrypts inbound media through the SDK before forwarding bytes", async () => {
      const bound = host();
      await started(
        createWecomAdapter(
          account("wecom", { websocket_url: "wss://custom.example.com" }),
          bound,
        ),
      );
      const client = sdk.wecom[0];
      expect(client.options).toMatchObject({
        botId: "bot",
        secret: "secret",
        wsUrl: "wss://custom.example.com",
      });
      client.emit("message", {
        body: {
          msgid: "m",
          msgtype: "file",
          file: { url: "https://cdn.test/encrypted", aeskey: "secret-key" },
          from: { userid: "user" },
        },
      });
      await vi.waitFor(() => expect(bound.receive).toHaveBeenCalledTimes(1));
      expect(client.downloadFile).toHaveBeenCalledWith(
        "https://cdn.test/encrypted",
        "secret-key",
      );
      expect(bound.receive.mock.calls[0][0].attachments).toEqual([
        {
          name: "paper.pdf",
          kind: "file",
          data: new TextEncoder().encode("%PDF-decrypted"),
        },
      ]);
    });
    // Reference: TestWeComChannelUnit proactive text/media, native callback media; TestWeComLocalImage.
    it.each([
      { callback: false, kind: "file" },
      { callback: true, kind: "file" },
      { callback: false, kind: "image" },
    ] as const)(
      "uploads native local media to its callback or concrete chat: $kind callback=$callback",
      async ({ callback, kind }) => {
        const bound = host();
        const adapter = await started(
          createWecomAdapter(account("wecom"), bound),
        );
        const frame = { headers: { req_id: "request" } };
        const inbound = message({
          conversationId: "chat",
          metadata: callback ? { frame } : {},
        });
        const filename = kind === "file" ? "paper.pdf" : "image.png";
        await adapter.send(inbound, {
          text: "",
          final: true,
          attachments: [
            {
              kind,
              name: filename,
              data: new TextEncoder().encode("LOCAL-BYTES"),
            },
          ],
        });
        const client = sdk.wecom[0];
        expect(client.uploadMedia).toHaveBeenCalledWith(
          Buffer.from("LOCAL-BYTES"),
          { type: kind, filename },
        );
        if (callback)
          expect(client.replyMedia).toHaveBeenCalledWith(
            frame,
            kind,
            "MEDIA_123",
          );
        else
          expect(client.sendMediaMessage).toHaveBeenCalledWith(
            "chat",
            kind,
            "MEDIA_123",
          );
      },
    );
    it("sends proactive markdown and keeps one stream identity through final output", async () => {
      const bound = host();
      const adapter = await started(
        createWecomAdapter(account("wecom"), bound),
      );
      const client = sdk.wecom[0];
      await adapter.send(message({ metadata: {} }), {
        text: "cron hello",
        final: true,
      });
      expect(client.sendMessage).toHaveBeenCalledWith("oc_chat", {
        msgtype: "markdown",
        markdown: { content: "cron hello" },
      });
      const frame = { headers: { req_id: "request" } };
      for (const [text, final] of [
        ["Hello", false],
        ["Hello world", false],
        ["Hello world!", true],
      ] as const)
        await adapter.send(message({ metadata: { frame } }), {
          key: "run",
          text,
          final,
        });
      expect(client.replyStream).toHaveBeenCalledTimes(3);
      const calls = client.replyStream.mock.calls;
      expect(new Set(calls.map((call: any[]) => call[1])).size).toBe(1);
      expect(calls.at(-1)[3]).toBe(true);
    });
  });
});
