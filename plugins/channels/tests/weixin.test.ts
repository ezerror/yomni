import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createWeixinAdapter,
  decodeWeixinKey,
  decryptWeixinMedia,
  encryptWeixinMedia,
  weixinHeaders,
} from "../src/adapters/weixin.js";
import type {
  ChannelAccount,
  ChannelAdapterHost,
  ChannelMessage,
} from "../src/types.js";

const account = (fields: Record<string, unknown> = {}): ChannelAccount => ({
  id: "wechat",
  name: "WeChat",
  kind: "weixin",
  enabled: true,
  projectId: "project",
  selection: {} as ChannelAccount["selection"],
  fields: { token: "test-token", account_id: "bot", ...fields },
  responseMode: "stream",
  showThinking: false,
  showToolHints: false,
});
const host = (): ChannelAdapterHost => ({
  signal: new AbortController().signal,
  receive: vi.fn(async () => {}),
  status: vi.fn(),
});
const json = (data: unknown, headers?: Record<string, string>): Response =>
  new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json", ...headers },
  });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("WeChat iLink", () => {
  it("sends the binding auth headers and uses AES-128-ECB PKCS7 keys encoded as base64 hex", () => {
    const headers = weixinHeaders("token");
    expect(headers.AuthorizationType).toBe("ilink_bot_token");
    expect(headers.Authorization).toBe("Bearer token");
    expect(Buffer.from(headers["X-WECHAT-UIN"], "base64")).toHaveLength(4);
    const key = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
    const bytes = Buffer.from("0123456789abcdef");
    const encrypted = encryptWeixinMedia(bytes, key);
    expect(encrypted).toHaveLength(32);
    expect(
      decryptWeixinMedia(
        encrypted,
        decodeWeixinKey(Buffer.from(key.toString("hex")).toString("base64")),
      ),
    ).toEqual(bytes);
    expect(() => decodeWeixinKey("no-key")).toThrow();
    expect(() => decryptWeixinMedia(encrypted.subarray(0, 9), key)).toThrow();
  });

  it("keeps QR tokens ephemeral and rejects stale polling after cancel/replacement", async () => {
    const fake = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("get_bot_qrcode"))
        return json({
          qrcode: "platform-secret",
          qrcode_img_content: "https://example.test/authorize",
        });
      return json({
        status: "confirmed",
        bot_token: "session-secret",
        ilink_bot_id: "bot@wechat.test",
        baseurl: "https://ilinkai.weixin.qq.com",
      });
    });
    vi.stubGlobal("fetch", fake);
    const adapter = createWeixinAdapter(account(), host());
    const begin = await adapter.setup!({ action: "begin" });
    expect(begin.token).not.toBe("platform-secret");
    expect(begin.verificationUrl).toBe("https://example.test/authorize");
    expect(await adapter.setup!({ action: "poll", token: "wrong" })).toEqual({
      status: "expired",
    });
    expect(fake).toHaveBeenCalledTimes(1);
    const result = await adapter.setup!({ action: "poll", token: begin.token });
    expect(result).toMatchObject({
      status: "success",
      fields: { token: "session-secret", account_id: "bot-wechat-test" },
    });
    expect(
      await adapter.setup!({ action: "poll", token: begin.token }),
    ).toEqual({ status: "expired" });
    const next = await adapter.setup!({ action: "begin" });
    expect(
      await adapter.setup!({ action: "cancel", token: next.token }),
    ).toEqual({ status: "cancelled" });
    expect(await adapter.setup!({ action: "poll", token: next.token })).toEqual(
      { status: "expired" },
    );
    await adapter.stop();
  });

  it("does not publish a QR result that completed after cancellation", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((done) => {
            resolve = done;
          }),
      ),
    );
    const adapter = createWeixinAdapter(account(), host());
    const begin = adapter.setup!({ action: "begin" });
    await adapter.setup!({ action: "cancel" });
    resolve(
      json({ qrcode: "secret", qrcode_img_content: "https://example.test/qr" }),
    );
    expect(await begin).toEqual({ status: "cancelled" });
    await adapter.stop();
  });

  it("uploads encrypted media, retries stale context once, and sends only completed replies", async () => {
    const posts: Array<{ url: string; init?: RequestInit }> = [];
    let sends = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        posts.push({ url, init });
        if (url.endsWith("sendmessage")) {
          sends++;
          return sends === 1
            ? json({ ret: -14 })
            : json({ ret: 0, context_token: "refreshed" });
        }
        if (url.endsWith("getuploadurl"))
          return json({ data: { upload_full_url: "https://cdn.test/upload" } });
        if (url === "https://cdn.test/upload")
          return new Response("", {
            headers: { "x-encrypted-param": "encrypted-query" },
          });
        return json({});
      }),
    );
    const adapter = createWeixinAdapter(account(), host());
    const message: ChannelMessage = {
      id: "m1",
      conversationId: "bot:user",
      senderId: "user",
      text: "hello",
      group: false,
      mentioned: true,
      metadata: { context_token: "stale" },
    };
    await adapter.send(message, { text: "partial", final: false });
    expect(posts).toHaveLength(0);
    await adapter.send(message, {
      text: "result",
      final: true,
      attachments: [
        { name: "hello.txt", kind: "file", data: Buffer.from("attachment") },
      ],
    });
    const sent = posts
      .filter((item) => item.url.endsWith("sendmessage"))
      .map((item) => JSON.parse(String(item.init?.body)));
    expect(sent[0].msg.context_token).toBe("stale");
    expect(sent[1].msg.context_token).toBeNull();
    expect(sent[2].msg.context_token).toBe("refreshed");
    expect(sent[2].msg.item_list[0]).toMatchObject({
      type: 4,
      file_item: {
        file_name: "hello.txt",
        len: "10",
        media: { encrypt_query_param: "encrypted-query", encrypt_type: 1 },
      },
    });
    const uploadRequest = JSON.parse(
      String(
        posts.find((item) => item.url.endsWith("getuploadurl"))!.init?.body,
      ),
    );
    const encrypted = posts.find(
      (item) => item.url === "https://cdn.test/upload",
    )!.init?.body as Uint8Array;
    expect(
      decryptWeixinMedia(
        encrypted,
        Buffer.from(uploadRequest.aeskey, "hex"),
      ).toString(),
    ).toBe("attachment");
    await adapter.stop();
  });

  it("stops the long poll and suppresses a late response after shutdown", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((done) => {
            resolve = done;
          }),
      ),
    );
    const ports = host();
    const adapter = createWeixinAdapter(account(), ports);
    await adapter.start();
    const stopped = adapter.stop();
    resolve(
      json({
        msgs: [
          {
            message_type: 1,
            from_user_id: "user",
            message_id: "late",
            item_list: [{ type: 1, text_item: { text: "late" } }],
          },
        ],
      }),
    );
    await stopped;
    expect(ports.receive).not.toHaveBeenCalled();
  });
});
