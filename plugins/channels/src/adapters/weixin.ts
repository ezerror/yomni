import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ChannelAccount,
  ChannelAdapter,
  ChannelAdapterHost,
  ChannelAttachment,
  ChannelMessage,
  ChannelReply,
  ChannelSetupRequest,
  ChannelSetupResult,
} from "../types.js";

// iLink transport and encrypted media protocol adapted from MIT octop-gateway 1.0.0.
type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const string = (value: unknown): string => (value == null ? "" : String(value));
const BASE = "https://ilinkai.weixin.qq.com";
const CDN = "https://novac2c.cdn.weixin.qq.com/c2c";
const MAX_MEDIA = 100 * 1024 * 1024;
interface WeixinIdentity {
  id: string;
  token: string;
  base: string;
}

export function weixinHeaders(token: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    Authorization: `Bearer ${token}`,
    "X-WECHAT-UIN": randomBytes(4).toString("base64"),
    "iLink-App-Id": "bot",
    "iLink-App-ClientVersion": "131584",
  };
}

export function decodeWeixinKey(value: string): Buffer {
  let hex = value;
  if (!/^[a-f\d]+$/i.test(hex))
    hex = Buffer.from(value, "base64").toString("ascii");
  if (!/^(?:[a-f\d]{2})+$/i.test(hex))
    throw new Error("WeChat media key is invalid.");
  const result = Buffer.alloc(16);
  Buffer.from(hex, "hex").copy(result, 0, 0, 16);
  return result;
}

export function encryptWeixinMedia(data: Uint8Array, key: Uint8Array): Buffer {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

export function decryptWeixinMedia(data: Uint8Array, key: Uint8Array): Buffer {
  const decipher = createDecipheriv("aes-128-ecb", key, null);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

class WeixinApiError extends Error {
  constructor(readonly code: number) {
    super(
      code === -14 || code === -2
        ? "WeChat authorization expired. Scan the QR code again."
        : "WeChat request failed. Check the connection and try again.",
    );
  }
}

function identities(account: ChannelAccount): WeixinIdentity[] {
  const fields = account.fields;
  const accounts =
    Array.isArray(fields.accounts) && fields.accounts.length
      ? fields.accounts
      : [fields];
  return accounts.map((value) => {
    const entry = object(value);
    return {
      id: string(entry.account_id || entry.bot_uin || account.id),
      token: string(entry.token),
      base: string(entry.base_url || BASE).replace(/\/$/, ""),
    };
  });
}

export function createWeixinAdapter(
  account: ChannelAccount,
  host: ChannelAdapterHost,
): ChannelAdapter {
  return new WeixinAdapter(account, host);
}

class WeixinAdapter implements ChannelAdapter {
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly accounts: WeixinIdentity[];
  private readonly contexts = new Map<string, string>();
  private readonly seen = new Map<string, number>();
  private readonly typingTimers = new Map<
    string,
    ReturnType<typeof setInterval>
  >();
  private sendTimes: number[] = [];
  private sendQueue: Promise<void> = Promise.resolve();
  private loops: Promise<void>[] = [];
  private running = false;
  private setupState?: {
    token: string;
    qrcode: string;
    controller: AbortController;
    expires: number;
  };

  constructor(
    private readonly account: ChannelAccount,
    private readonly host: ChannelAdapterHost,
  ) {
    this.signal = AbortSignal.any([host.signal, this.controller.signal]);
    this.accounts = identities(account);
    this.signal.addEventListener(
      "abort",
      () => {
        this.running = false;
        this.setupState?.controller.abort();
      },
      { once: true },
    );
  }

  private checkCredentials(): void {
    if (!this.accounts.length || this.accounts.some((item) => !item.token))
      throw new Error("Enter a WeChat token or scan the QR code.");
  }

  private async api(
    identity: WeixinIdentity,
    endpoint: string,
    payload: Json,
    timeout = 45000,
  ): Promise<Json> {
    this.signal.throwIfAborted();
    const response = await fetch(`${identity.base}/ilink/bot/${endpoint}`, {
      method: "POST",
      headers: weixinHeaders(identity.token),
      body: JSON.stringify({
        ...payload,
        base_info: { channel_version: "2.2.0" },
      }),
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(timeout)]),
    });
    if (!response.ok) throw new WeixinApiError(response.status);
    const result = object(await response.json());
    const code = Number(result.errcode || result.ret || 0);
    if (code) throw new WeixinApiError(code);
    return result;
  }

  async probe(): Promise<void> {
    this.checkCredentials();
    // A short getupdates validates the actual session without binding a receive loop.
    await Promise.all(
      this.accounts.map((identity) =>
        this.api(
          identity,
          "getupdates",
          { get_updates_buf: "", longpolling_timeout_ms: 1 },
          10000,
        ),
      ),
    );
  }

  async start(): Promise<void> {
    this.checkCredentials();
    this.signal.throwIfAborted();
    if (this.running) return;
    this.running = true;
    this.host.status("connecting");
    this.loops = this.accounts.map((identity) => this.poll(identity));
  }

  async stop(): Promise<void> {
    this.running = false;
    this.controller.abort();
    this.setupState?.controller.abort();
    this.setupState = undefined;
    for (const timer of this.typingTimers.values()) clearInterval(timer);
    this.typingTimers.clear();
    await Promise.allSettled(this.loops);
    this.loops = [];
    this.contexts.clear();
    this.seen.clear();
  }

  private async poll(identity: WeixinIdentity): Promise<void> {
    let cursor = "";
    let timeout = 35000;
    let failures = 0;
    while (this.running && !this.signal.aborted) {
      try {
        const result = await this.api(
          identity,
          "getupdates",
          { get_updates_buf: cursor, longpolling_timeout_ms: timeout },
          timeout + 5000,
        );
        if (!this.running || this.signal.aborted) break;
        this.host.status("connected");
        failures = 0;
        cursor = string(
          result.get_updates_buf || result.getUpdatesBuf || cursor,
        );
        const nextTimeout = Number(
          result.longpolling_timeout_ms || result.longpollingTimeoutMs,
        );
        if (nextTimeout > 0) timeout = Math.min(nextTimeout, 120000);
        const messages = Array.isArray(result.msgs) ? result.msgs : [];
        for (const raw of messages) {
          if (!this.running || this.signal.aborted) break;
          const data = object(raw);
          if (Number(data.message_type ?? data.messageType) !== 1) continue;
          const message = await this.inbound(identity, data);
          if (message && this.running && !this.signal.aborted) {
            void this.typing(identity, message).catch(() => {});
            const started = Date.now();
            const timer = setInterval(() => {
              if (this.signal.aborted || Date.now() - started > 300000) {
                clearInterval(timer);
                this.typingTimers.delete(message.id);
                return;
              }
              void this.typing(identity, message).catch(() => {});
            }, 5000);
            timer.unref?.();
            this.typingTimers.set(message.id, timer);
            void this.host.receive(message).catch(() => {
              if (!this.signal.aborted)
                this.host.status("error", "message_failed");
            });
          }
        }
        // Some brokers return immediately on idle; prevent a busy loop.
        if (!messages.length)
          await delay(100, undefined, { signal: this.signal });
      } catch (error) {
        if (this.signal.aborted) break;
        if (error instanceof Error && error.name === "TimeoutError") continue;
        const expired =
          error instanceof WeixinApiError && [-14, -2].includes(error.code);
        this.host.status(
          "error",
          expired ? "authorization_expired" : "connection_failed",
        );
        try {
          await delay(
            expired
              ? 300000
              : Math.min(60000, 1000 * 2 ** Math.min(++failures, 6)),
            undefined,
            { signal: this.signal },
          );
        } catch {
          break;
        }
      }
    }
  }

  private async inbound(
    identity: WeixinIdentity,
    data: Json,
  ): Promise<ChannelMessage | undefined> {
    const sender = string(
      data.from_user_id || data.fromUserId || data.ilink_user_id,
    );
    if (!sender) return undefined;
    const id = string(data.message_id || data.messageId || randomUUID());
    const dedup = `${identity.id}:${id}`;
    for (const [key, expires] of this.seen)
      if (expires < Date.now()) this.seen.delete(key);
    if (this.seen.has(dedup)) return undefined;
    this.seen.set(dedup, Date.now() + 300000);
    const context = string(data.context_token || data.contextToken);
    if (context) this.contexts.set(`${identity.id}:${sender}`, context);
    const text: string[] = [];
    const attachments: ChannelAttachment[] = [];
    const items = data.item_list || data.itemList || [];
    for (const raw of Array.isArray(items) ? items : []) {
      const item = object(raw);
      const type = Number(item.type);
      const entry = object(
        item[
          type === 1
            ? "text_item"
            : type === 2
              ? "image_item"
              : type === 3
                ? "voice_item"
                : type === 4
                  ? "file_item"
                  : "video_item"
        ] ||
          item[
            type === 1
              ? "textItem"
              : type === 2
                ? "imageItem"
                : type === 3
                  ? "voiceItem"
                  : type === 4
                    ? "fileItem"
                    : "videoItem"
          ],
      );
      if (type === 1 || type === 3) {
        if (entry.text || item.content)
          text.push(string(entry.text || item.content));
        if (type === 1 || !entry.media) continue;
      }
      if (![2, 3, 4, 5].includes(type)) continue;
      const kind =
        type === 2
          ? "image"
          : type === 3
            ? "audio"
            : type === 5
              ? "video"
              : "file";
      const media = object(entry.media);
      const param = string(
        media.encrypt_query_param || media.encryptQueryParam,
      );
      const url = param
        ? `${CDN}/download?encrypted_query_param=${encodeURIComponent(param)}`
        : string(entry.url || item.url);
      if (!url) continue;
      const response = await fetch(url, { signal: this.signal });
      if (!response.ok) throw new Error("WeChat attachment download failed.");
      let bytes = await this.bytes(response);
      const key = string(
        entry.aeskey || entry.aesKey || media.aes_key || media.aesKey,
      );
      if (param && key) bytes = decryptWeixinMedia(bytes, decodeWeixinKey(key));
      attachments.push({
        name: string(
          entry.file_name ||
            entry.fileName ||
            `${kind}-${id}${this.extension(bytes)}`,
        ),
        kind,
        mimeType: response.headers.get("content-type") || undefined,
        data: bytes,
      });
    }
    return {
      id,
      conversationId: `${identity.id}:${sender}`,
      senderId: sender,
      text: text.join("\n") || string(data.content),
      group: false,
      mentioned: true,
      attachments,
      metadata: {
        account_id: identity.id,
        from_user_id: sender,
        context_token: context,
      },
    };
  }

  private extension(bytes: Uint8Array): string {
    const data = Buffer.from(bytes);
    if (data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
      return ".png";
    if (data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return ".jpg";
    if (data.subarray(0, 3).toString() === "GIF") return ".gif";
    if (data.subarray(0, 4).toString() === "%PDF") return ".pdf";
    return ".bin";
  }

  private async bytes(response: Response): Promise<Buffer> {
    if (Number(response.headers.get("content-length")) > MAX_MEDIA) {
      await response.body?.cancel();
      throw new Error("WeChat attachment exceeds 100 MiB.");
    }
    const reader = response.body?.getReader();
    if (!reader) return Buffer.alloc(0);
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_MEDIA)
          throw new Error("WeChat attachment exceeds 100 MiB.");
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks);
  }

  private async typing(
    identity: WeixinIdentity,
    message: ChannelMessage,
    status = 1,
  ): Promise<void> {
    const token = this.contexts.get(`${identity.id}:${message.senderId}`) || "";
    const config = await this.api(identity, "getconfig", {
      ilink_user_id: message.senderId,
      context_token: token,
    });
    if (config.typing_ticket)
      await this.api(
        identity,
        "sendtyping",
        {
          ilink_user_id: message.senderId,
          typing_ticket: config.typing_ticket,
          status,
        },
        10000,
      );
  }

  private async sendItems(
    identity: WeixinIdentity,
    user: string,
    items: Json[],
    context: string,
  ): Promise<void> {
    const slot = this.sendQueue
      .catch(() => {})
      .then(async () => {
        this.sendTimes = this.sendTimes.filter(
          (time) => time > Date.now() - 60000,
        );
        if (this.sendTimes.length >= 5)
          await delay(
            Math.max(0, this.sendTimes[0] + 60000 - Date.now()),
            undefined,
            { signal: this.signal },
          );
        this.signal.throwIfAborted();
        this.sendTimes.push(Date.now());
      });
    this.sendQueue = slot;
    await slot;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await this.api(identity, "sendmessage", {
          msg: {
            from_user_id: "",
            to_user_id: user,
            client_id: `pal-weixin-${randomUUID()}`,
            message_type: 2,
            message_state: 2,
            context_token: context || null,
            item_list: items,
          },
        });
        const refreshed =
          result.context_token || object(result.data).context_token;
        if (refreshed)
          this.contexts.set(`${identity.id}:${user}`, string(refreshed));
        return;
      } catch (error) {
        if (
          attempt === 0 &&
          context &&
          error instanceof WeixinApiError &&
          [-14, -2].includes(error.code)
        ) {
          context = "";
          this.contexts.delete(`${identity.id}:${user}`);
          continue;
        }
        throw error;
      }
    }
  }

  async send(message: ChannelMessage, reply: ChannelReply): Promise<void> {
    // iLink has no edit-message stream; only the completed result is delivered.
    if (!reply.final) return;
    const typingTimer = this.typingTimers.get(message.id);
    if (typingTimer) clearInterval(typingTimer);
    this.typingTimers.delete(message.id);
    const identity =
      this.accounts.find((item) => item.id === message.metadata?.account_id) ||
      this.accounts[0];
    if (!identity) throw new Error("Connect a WeChat account first.");
    const user = string(message.metadata?.from_user_id || message.senderId);
    const context =
      this.contexts.get(`${identity.id}:${user}`) ||
      string(message.metadata?.context_token);
    if (reply.text)
      await this.sendItems(
        identity,
        user,
        [{ type: 1, text_item: { text: reply.text } }],
        context,
      );
    for (const attachment of reply.attachments || []) {
      this.signal.throwIfAborted();
      const bytes = attachment.data
        ? Buffer.from(attachment.data)
        : attachment.url
          ? await this.bytes(
              await fetch(attachment.url, { signal: this.signal }),
            )
          : undefined;
      if (!bytes?.length || bytes.length > MAX_MEDIA)
        throw new Error("Choose an attachment smaller than 100 MiB.");
      const key = randomBytes(16);
      const encrypted = encryptWeixinMedia(bytes, key);
      const md5 = createHash("md5").update(bytes).digest("hex");
      const filekey = `pal_${randomUUID().replaceAll("-", "").slice(0, 8)}_${md5.slice(0, 8)}`;
      const isImage =
        attachment.kind === "image" ||
        attachment.mimeType?.startsWith("image/");
      const isVideo =
        attachment.kind === "video" ||
        attachment.mimeType?.startsWith("video/");
      const mediaType = isImage ? 1 : isVideo ? 2 : 3;
      const result = await this.api(identity, "getuploadurl", {
        filekey,
        media_type: mediaType,
        to_user_id: user,
        rawsize: bytes.length,
        rawfilemd5: md5,
        filesize: encrypted.length,
        no_need_thumb: true,
        aeskey: key.toString("hex"),
      });
      const upload = object(result.data || result);
      const param = string(upload.upload_param || upload.uploadParam);
      const url =
        string(upload.upload_full_url || upload.uploadFullUrl) ||
        (param
          ? `${CDN}/upload?encrypted_query_param=${encodeURIComponent(param)}&filekey=${encodeURIComponent(filekey)}`
          : "");
      if (!url)
        throw new Error("WeChat could not prepare the attachment upload.");
      const response = await fetch(url, {
        method: "POST",
        body: Uint8Array.from(encrypted),
        headers: { "Content-Type": "application/octet-stream" },
        signal: this.signal,
      });
      if (!response.ok || !response.headers.get("x-encrypted-param"))
        throw new Error("WeChat attachment upload failed. Try again.");
      const payload: Json = {
        media: {
          encrypt_query_param: response.headers.get("x-encrypted-param"),
          aes_key: Buffer.from(key.toString("hex")).toString("base64"),
          encrypt_type: 1,
        },
      };
      if (isImage) payload.mid_size = encrypted.length;
      else if (isVideo) payload.video_size = encrypted.length;
      else {
        payload.file_name = attachment.name;
        payload.len = string(bytes.length);
        payload.rawfilemd5 = md5;
      }
      const itemKey = isImage
        ? "image_item"
        : isVideo
          ? "video_item"
          : "file_item";
      await this.sendItems(
        identity,
        user,
        [{ type: isImage ? 2 : isVideo ? 5 : 4, [itemKey]: payload }],
        this.contexts.get(`${identity.id}:${user}`) || context,
      );
    }
    void this.typing(identity, message, 2).catch(() => {});
  }

  async setup(request: ChannelSetupRequest): Promise<ChannelSetupResult> {
    this.signal.throwIfAborted();
    if (request.action === "cancel") {
      this.setupState?.controller.abort();
      this.setupState = undefined;
      return { status: "cancelled" };
    }
    if (request.action === "begin") {
      this.setupState?.controller.abort();
      const controller = new AbortController();
      const state = {
        token: randomUUID(),
        qrcode: "",
        controller,
        expires: Date.now() + 480000,
      };
      this.setupState = state;
      const response = await fetch(
        `${BASE}/ilink/bot/get_bot_qrcode?bot_type=3`,
        {
          headers: { "iLink-App-ClientVersion": "1" },
          signal: AbortSignal.any([
            this.signal,
            controller.signal,
            AbortSignal.timeout(15000),
          ]),
        },
      );
      if (!response.ok)
        throw new Error("WeChat could not create a QR code. Try again.");
      const data = object(await response.json());
      if (!data.qrcode || !data.qrcode_img_content)
        throw new Error("WeChat returned an incomplete QR code. Try again.");
      if (this.setupState !== state || controller.signal.aborted)
        return { status: "cancelled" };
      state.qrcode = string(data.qrcode);
      return {
        status: "pending",
        token: state.token,
        qrUrl: string(data.qrcode_img_content),
        verificationUrl: string(data.qrcode_img_content),
      };
    }
    const state = this.setupState;
    if (!state || state.token !== request.token || state.expires < Date.now())
      return { status: "expired" };
    const response = await fetch(
      `${BASE}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(state.qrcode)}`,
      {
        headers: { "iLink-App-ClientVersion": "1" },
        signal: AbortSignal.any([
          this.signal,
          state.controller.signal,
          AbortSignal.timeout(40000),
        ]),
      },
    );
    if (!response.ok) throw new Error("WeChat QR check failed. Try again.");
    const data = object(await response.json());
    if (this.setupState !== state || state.controller.signal.aborted)
      return { status: "cancelled" };
    if (data.status === "confirmed") {
      if (!data.bot_token || !data.ilink_bot_id)
        throw new Error(
          "WeChat did not return account credentials. Scan again.",
        );
      this.setupState = undefined;
      return {
        status: "success",
        fields: {
          account_id: string(data.ilink_bot_id).replace(/[@.]/g, "-"),
          token: string(data.bot_token),
          base_url: string(data.baseurl || BASE),
          user_id: string(data.ilink_user_id),
        },
      };
    }
    if (data.status === "expired") {
      this.setupState = undefined;
      return { status: "expired" };
    }
    return {
      status:
        data.status === "scaned" || data.status === "scanned"
          ? "scanned"
          : "pending",
      token: state.token,
    };
  }
}
