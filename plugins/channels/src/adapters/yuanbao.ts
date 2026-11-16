import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import WebSocket from "ws";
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
import {
  decodeYuanbaoFrame,
  yuanbaoAuth,
  yuanbaoCosSignature,
  yuanbaoFrame,
  yuanbaoHeartbeat,
  yuanbaoImageSize,
  yuanbaoMessagePayload,
  yuanbaoObject as object,
  yuanbaoSignature,
  yuanbaoStatus,
  yuanbaoString as string,
  type YuanbaoJson as Json,
} from "./yuanbao-protocol.js";

// Transport/media implementation adapted from MIT octop-gateway 1.0.0.
const BASE = "https://bot.yuanbao.tencent.com";
const WS = "wss://bot-wss.yuanbao.tencent.com/wss/connection";
const BIZ = "yuanbao_openclaw_proxy";
const ACCESS = "conn_access";
const MAX_MEDIA = 50 * 1024 * 1024;
interface Token {
  value: string;
  bot: string;
  source: string;
  expires: number;
}
interface Pending {
  resolve(data: Buffer): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
}

export function parseYuanbaoMessage(
  data: Json,
  bot = "",
  base = BASE,
): ChannelMessage | undefined {
  const sender = string(data.from_account || data.from_user);
  if (!sender || sender === bot) return undefined;
  const group = string(data.group_code);
  const text: string[] = [];
  const attachments: ChannelAttachment[] = [];
  for (const raw of Array.isArray(data.msg_body) ? data.msg_body : []) {
    const element = object(raw);
    const content = object(element.msg_content);
    const type = string(element.msg_type);
    if (type === "TIMTextElem") {
      if (content.text) text.push(string(content.text));
      continue;
    }
    const kind =
      type === "TIMImageElem"
        ? "image"
        : type === "TIMSoundElem"
          ? "audio"
          : type === "TIMVideoFileElem"
            ? "video"
            : "file";
    const info = Array.isArray(content.image_info_array)
      ? content.image_info_array.map(object)
      : [];
    const url = string(
      content.url || content.sound || info.find((item) => item.url)?.url,
    );
    if (url)
      attachments.push({
        name: string(
          content.file_name ||
            content.fileName ||
            content.filename ||
            `${kind}-${data.msg_id || randomUUID()}`,
        ),
        kind,
        url: normalizeYuanbaoUrl(url, base),
      });
    else if (content.text || content.desc)
      text.push(string(content.text || content.desc));
  }
  if (!Array.isArray(data.msg_body)) {
    const content = object(data.content);
    if (content.text) text.push(string(content.text));
    else if (content.url)
      attachments.push({
        name: string(content.filename || "file"),
        url: normalizeYuanbaoUrl(string(content.url), base),
        kind: ["image", "audio", "video"].includes(string(data.message_type))
          ? (data.message_type as "image" | "audio" | "video")
          : "file",
      });
  }
  return {
    id: string(
      data.msg_id ||
        data.msg_key ||
        data.MsgKey ||
        data.message_id ||
        randomUUID(),
    ),
    conversationId: group || string(data.conversation_id) || sender,
    senderId: sender,
    senderName: string(data.sender_nickname) || undefined,
    text: text.join("\n"),
    group: !!group || string(data.callback_command).startsWith("Group."),
    mentioned: true,
    attachments,
    metadata: {
      group_code: group,
      reply_to_account: sender,
      msg_id: string(data.msg_id),
      private_from_group_code: string(data.private_from_group_code),
      bot_id: bot,
      trace_id: string(data.trace_id || object(data.log_ext).trace_id),
      conversation_id: string(data.conversation_id),
      message_id: string(data.message_id),
    },
  };
}

export function normalizeYuanbaoUrl(value: string, base = BASE): string {
  if (value.startsWith("//")) return `https:${value}`;
  if (value.startsWith("/")) return `${base}${value}`;
  return /^https?:\/\//.test(value) ? value : `https://${value}`;
}
export function yuanbaoResourceId(value: string): string {
  try {
    const url = new URL(value);
    return (
      url.searchParams.get("resourceId") ||
      url.searchParams.get("resourceid") ||
      ""
    );
  } catch {
    return "";
  }
}

export function createYuanbaoAdapter(
  account: ChannelAccount,
  host: ChannelAdapterHost,
): ChannelAdapter {
  return new YuanbaoAdapter(account, host);
}

class YuanbaoAdapter implements ChannelAdapter {
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly base: string;
  private readonly wsUrl: string;
  private readonly appKey: string;
  private readonly appSecret: string;
  private readonly pending = new Map<string, Pending>();
  private readonly seen = new Map<string, number>();
  private readonly typingTimers = new Map<
    string,
    ReturnType<typeof setInterval>
  >();
  private sendTimes: number[] = [];
  private sendQueue: Promise<void> = Promise.resolve();
  private token?: Token;
  private socket?: WebSocket;
  private heartbeat?: ReturnType<typeof setInterval>;
  private retry?: ReturnType<typeof setTimeout>;
  private reconnecting?: Promise<void>;
  private sequence = 0;
  private failures = 0;
  private active = false;
  private setupState?: {
    token: string;
    scan: string;
    access: string;
    expires: number;
    controller: AbortController;
  };

  constructor(
    private readonly account: ChannelAccount,
    private readonly host: ChannelAdapterHost,
  ) {
    this.signal = AbortSignal.any([host.signal, this.controller.signal]);
    const base = string(
      account.fields.api_domain ||
        account.fields.apiDomain ||
        account.fields.api_base ||
        BASE,
    )
      .trim()
      .replace(/\/+$/, "");
    this.base = /^https?:\/\//.test(base) ? base : `https://${base}`;
    const ws = string(
      account.fields.ws_url || account.fields.wsUrl || WS,
    ).trim();
    this.wsUrl = /^wss?:\/\//.test(ws)
      ? ws
      : /^https?:\/\//.test(ws)
        ? ws.replace(/^https?:/, "wss:")
        : `wss://${ws}`;
    this.appKey = string(
      account.fields.app_key || account.fields.appKey,
    ).trim();
    this.appSecret = string(
      account.fields.app_secret || account.fields.appSecret,
    ).trim();
    this.signal.addEventListener(
      "abort",
      () => {
        this.active = false;
        this.cleanupSocket();
        if (this.retry) clearTimeout(this.retry);
        if (this.heartbeat) clearInterval(this.heartbeat);
        this.setupState?.controller.abort();
      },
      { once: true },
    );
  }

  private credentials(): void {
    if (!this.appKey || !this.appSecret)
      throw new Error(
        "Enter the Yuanbao app key and app secret, or scan the QR code.",
      );
  }
  private next(): number {
    this.sequence = (this.sequence + 1) >>> 0;
    return this.sequence;
  }

  private async json(
    path: string,
    body?: Json,
    headers: Record<string, string> = {},
    signal = this.signal,
  ): Promise<Json> {
    signal.throwIfAborted();
    const response = await fetch(`${this.base}${path}`, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: { "Content-Type": "application/json", ...headers },
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    });
    if (!response.ok)
      throw new Error(
        response.status === 401
          ? "Yuanbao authorization expired. Reconnect the account."
          : "Yuanbao request failed. Check the connection and try again.",
      );
    const result = object(await response.json());
    if (Number(result.code || 0))
      throw new Error(
        "Yuanbao rejected the request. Check the account configuration.",
      );
    return object(result.data || result);
  }

  private async signToken(force = false): Promise<Token> {
    this.credentials();
    if (!force && this.token && this.token.expires > Date.now())
      return this.token;
    const nonce = randomBytes(16).toString("hex");
    const timestamp = `${new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19)}+08:00`;
    const headers = {
      "X-AppVersion": "1.0.0",
      "X-OperationSystem": string(
        this.account.fields.app_operation_system ||
          this.account.fields.operation_system ||
          this.account.fields.operationSystem ||
          process.platform,
      ),
      "X-Instance-Id": string(this.account.fields.instance_id || "17"),
      "X-Bot-Version": "1.0.0",
      ...this.routeHeader(),
    };
    const data = await this.json(
      "/api/v5/robotLogic/sign-token",
      {
        app_key: this.appKey,
        nonce,
        timestamp,
        signature: yuanbaoSignature(
          this.appSecret,
          nonce,
          timestamp,
          this.appKey,
        ),
      },
      headers,
    );
    if (!data.token || !data.bot_id)
      throw new Error(
        "Yuanbao did not return valid bot credentials. Check the app key and secret.",
      );
    this.token = {
      value: string(data.token),
      bot: string(data.bot_id),
      source: string(data.source || this.account.fields.source || "web"),
      expires:
        Date.now() + Math.max(Number(data.duration || 3600) - 300, 60) * 1000,
    };
    return this.token;
  }

  private routeHeader(): Record<string, string> {
    const route = string(
      this.account.fields.route_env || this.account.fields.routeEnv,
    );
    return route ? { "X-Route-Env": route } : {};
  }
  private tokenHeaders(token: Token): Record<string, string> {
    return {
      "X-ID": token.bot,
      "X-Token": token.value,
      "X-Source": token.source || "web",
      ...this.routeHeader(),
    };
  }

  async probe(): Promise<void> {
    this.signal.throwIfAborted();
    // Probe includes the real auth-bind exchange, so a valid REST token alone is insufficient.
    if (this.socket?.readyState === WebSocket.OPEN) {
      await this.signToken();
      return;
    }
    try {
      await this.connect();
    } finally {
      if (!this.active) this.cleanupSocket();
    }
  }

  async start(): Promise<void> {
    this.credentials();
    this.signal.throwIfAborted();
    if (this.active) return;
    this.active = true;
    this.host.status("connecting");
    try {
      await this.connect();
    } catch {
      if (!this.signal.aborted) {
        this.host.status("error", "connection_failed");
        this.scheduleReconnect();
      }
    }
    if (this.signal.aborted) return;
    this.heartbeat = setInterval(() => {
      if (!this.active || this.signal.aborted) return;
      if (this.token && this.token.expires <= Date.now()) {
        void this.reconnect().catch(() => this.scheduleReconnect());
        return;
      }
      if (this.socket?.readyState === WebSocket.OPEN)
        void this.request("ping", ACCESS, Buffer.alloc(0), false).catch(() =>
          this.socket?.terminate(),
        );
    }, 30000);
    this.heartbeat.unref?.();
  }

  async stop(): Promise<void> {
    this.active = false;
    this.controller.abort();
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.retry) clearTimeout(this.retry);
    this.heartbeat = undefined;
    this.retry = undefined;
    this.cleanupSocket();
    this.setupState?.controller.abort();
    this.setupState = undefined;
    for (const timer of this.typingTimers.values()) clearInterval(timer);
    this.typingTimers.clear();
    await this.reconnecting?.catch(() => {});
    this.seen.clear();
  }

  private cleanupSocket(): void {
    const old = this.socket;
    this.socket = undefined;
    old?.terminate();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(
        new Error("Yuanbao connection was closed. Reconnect and try again."),
      );
    }
    this.pending.clear();
  }

  private async connect(): Promise<void> {
    this.signal.throwIfAborted();
    const token = await this.signToken();
    this.signal.throwIfAborted();
    this.cleanupSocket();
    const socket = new WebSocket(this.wsUrl, { handshakeTimeout: 15000 });
    this.socket = socket;
    socket.on("error", () => {});
    socket.on("message", (raw, binary) => {
      if (this.signal.aborted || this.socket !== socket) return;
      try {
        if (binary) {
          const frame = decodeYuanbaoFrame(
            Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer),
          );
          if (frame.head.type === 1) {
            const pending = this.pending.get(frame.head.id);
            if (pending) {
              clearTimeout(pending.timeout);
              this.pending.delete(frame.head.id);
              pending.resolve(frame.data);
            }
          } else if (frame.head.type === 2) {
            if (frame.head.ack)
              socket.send(
                yuanbaoFrame({ ...frame.head, type: 3, sequence: this.next() }),
              );
            if (frame.head.command === "inbound_message" && this.active)
              void this.incoming(
                object(JSON.parse(frame.data.toString())),
              ).catch(() => {
                if (!this.signal.aborted)
                  this.host.status("error", "message_failed");
              });
            if (frame.head.command === "kickout") {
              this.token = undefined;
              socket.terminate();
            }
          }
        } else if (this.active)
          void this.incoming(object(JSON.parse(raw.toString()))).catch(() => {
            if (!this.signal.aborted)
              this.host.status("error", "message_failed");
          });
      } catch {
        if (!this.signal.aborted) this.host.status("error", "invalid_message");
      }
    });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.cleanupSocket();
      if (this.active && !this.signal.aborted) {
        this.host.status("error", "connection_failed");
        this.scheduleReconnect();
      }
    });
    const abort = () => socket.terminate();
    this.signal.addEventListener("abort", abort, { once: true });
    socket.once("close", () => this.signal.removeEventListener("abort", abort));
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = () => {
          socket.off("open", open);
          reject(new Error("Yuanbao could not connect. Check the network."));
        };
        const open = () => {
          socket.off("error", fail);
          socket.off("close", fail);
          resolve();
        };
        socket.once("open", open);
        socket.once("error", fail);
        socket.once("close", fail);
      });
      const response = await this.request(
        "auth-bind",
        ACCESS,
        yuanbaoAuth(
          token.bot,
          token.source,
          token.value,
          string(this.account.fields.route_env || this.account.fields.routeEnv),
          string(
            this.account.fields.app_operation_system ||
              this.account.fields.operation_system ||
              this.account.fields.operationSystem ||
              process.platform,
          ),
        ),
      );
      const code = yuanbaoStatus(response);
      if (code && code !== 41101) {
        if ([41103, 41104, 41108].includes(code)) this.token = undefined;
        throw new Error(
          "Yuanbao bot authorization failed. Check the app credentials.",
        );
      }
      this.failures = 0;
      if (this.active && !this.signal.aborted) this.host.status("connected");
    } catch (error) {
      if (this.socket === socket) this.cleanupSocket();
      throw error;
    }
  }

  private async reconnect(): Promise<void> {
    if (!this.reconnecting)
      this.reconnecting = this.connect().finally(() => {
        this.reconnecting = undefined;
      });
    return this.reconnecting;
  }

  private scheduleReconnect(): void {
    if (this.retry || !this.active || this.signal.aborted) return;
    const delays = [1000, 2000, 5000, 10000, 30000, 60000];
    this.retry = setTimeout(
      () => {
        this.retry = undefined;
        if (this.active && !this.signal.aborted)
          void this.reconnect().catch(() => this.scheduleReconnect());
      },
      delays[Math.min(this.failures++, delays.length - 1)],
    );
    this.retry.unref?.();
  }

  private async request(
    command: string,
    module: string,
    payload: Buffer,
    wait = true,
    id = `${command}_${this.next()}`,
  ): Promise<Buffer> {
    this.signal.throwIfAborted();
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN)
      throw new Error("Yuanbao is reconnecting. Try again when connected.");
    const response = wait
      ? new Promise<Buffer>((resolve, reject) => {
          const timeout = setTimeout(() => {
            this.pending.delete(id);
            reject(new Error("Yuanbao reply timed out. Try again."));
          }, 30000);
          this.pending.set(id, { resolve, reject, timeout });
        })
      : Promise.resolve(Buffer.alloc(0));
    try {
      socket.send(
        yuanbaoFrame(
          { type: 0, command, module, id, sequence: this.next() },
          payload,
        ),
        (error) => {
          if (!error) return;
          const pending = this.pending.get(id);
          if (pending) {
            clearTimeout(pending.timeout);
            this.pending.delete(id);
            pending.reject(new Error("Yuanbao could not send the request."));
          }
        },
      );
    } catch {
      const pending = this.pending.get(id);
      if (pending) {
        clearTimeout(pending.timeout);
        this.pending.delete(id);
        pending.reject(new Error("Yuanbao could not send the request."));
      }
    }
    return response;
  }

  private async incoming(data: Json): Promise<void> {
    if (!this.active || this.signal.aborted) return;
    const message = parseYuanbaoMessage(data, this.token?.bot, this.base);
    if (!message || (!message.text && !message.attachments?.length)) return;
    for (const [key, timestamp] of this.seen)
      if (timestamp < Date.now() - 300000) this.seen.delete(key);
    if (this.seen.has(message.id)) return;
    this.seen.set(message.id, Date.now());
    for (const attachment of message.attachments || []) {
      const response = await this.download(string(attachment.url));
      attachment.data = await this.bytes(response);
      attachment.mimeType = response.headers.get("content-type") || undefined;
      delete attachment.url;
    }
    if (!this.active || this.signal.aborted) return;
    const started = Date.now();
    const beat = setInterval(() => {
      if (this.signal.aborted || Date.now() - started > 300000) {
        clearInterval(beat);
        this.typingTimers.delete(message.id);
        return;
      }
      void this.replyHeartbeat(message, false).catch(() => {});
    }, 2000);
    beat.unref?.();
    this.typingTimers.set(message.id, beat);
    await this.replyHeartbeat(message, false).catch(() => {});
    if (this.active && !this.signal.aborted) await this.host.receive(message);
  }

  private async replyHeartbeat(
    message: ChannelMessage,
    final: boolean,
  ): Promise<void> {
    if (!this.token) return;
    const target = string(
      message.metadata?.group_code ||
        message.metadata?.reply_to_account ||
        message.conversationId,
    );
    await this.request(
      message.group ? "send_group_heartbeat" : "send_private_heartbeat",
      BIZ,
      yuanbaoHeartbeat(this.token.bot, target, message.group, final),
      false,
    );
  }

  private normalizeUrl(value: string): string {
    return normalizeYuanbaoUrl(value, this.base);
  }

  private async download(url: string): Promise<Response> {
    let token = await this.signToken();
    let normalized = this.normalizeUrl(url);
    const resourceId = yuanbaoResourceId(normalized);
    let headers: Record<string, string> = {};
    if (resourceId) {
      const resolve = () =>
        this.json(
          `/api/resource/v1/download?resourceId=${encodeURIComponent(resourceId)}`,
          undefined,
          this.tokenHeaders(token),
        );
      let data: Json;
      try {
        data = await resolve();
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !error.message.includes("authorization expired")
        )
          throw error;
        token = await this.signToken(true);
        data = await resolve();
      }
      normalized = this.normalizeUrl(string(data.url || data.realUrl));
    } else if (new URL(normalized).origin === new URL(this.base).origin)
      headers = {
        "X-Token": token.value,
        Authorization: `Bearer ${token.value}`,
      };
    const response = await fetch(normalized, {
      headers,
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(120000)]),
    });
    if (!response.ok)
      throw new Error("Yuanbao attachment download failed. Try again.");
    return response;
  }

  private async bytes(response: Response): Promise<Buffer> {
    if (Number(response.headers.get("content-length")) > MAX_MEDIA) {
      await response.body?.cancel();
      throw new Error("Yuanbao attachment exceeds 50 MiB.");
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
          throw new Error("Yuanbao attachment exceeds 50 MiB.");
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks);
  }

  private async upload(attachment: ChannelAttachment): Promise<Json> {
    const token = await this.signToken();
    const bytes = attachment.data
      ? Buffer.from(attachment.data)
      : attachment.url
        ? await this.bytes(await this.download(attachment.url))
        : Buffer.alloc(0);
    if (!bytes.length || bytes.length > MAX_MEDIA)
      throw new Error("Choose a Yuanbao attachment smaller than 50 MiB.");
    const mime = attachment.mimeType || "application/octet-stream";
    const credentials = await this.json(
      "/api/resource/genUploadInfo",
      {
        fileName: attachment.name,
        fileId: randomBytes(16).toString("hex"),
        docFrom: "localDoc",
        docOpenId: "",
      },
      { ...this.tokenHeaders(token), "X-Source": "web" },
    );
    if (
      !credentials.bucketName ||
      !credentials.location ||
      !credentials.encryptTmpSecretId ||
      !credentials.encryptTmpSecretKey
    )
      throw new Error("Yuanbao could not prepare the attachment upload.");
    const host = `${credentials.bucketName}.cos.accelerate.myqcloud.com`;
    const path = `/${string(credentials.location).replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/")}`;
    const now = Math.floor(Date.now() / 1000);
    const start = Number(credentials.startTime || now);
    const expires = Math.max(
      Number(credentials.expiredTime || now + 3600) - now,
      60,
    );
    const security = string(credentials.encryptToken);
    const authorization = yuanbaoCosSignature(
      "put",
      path,
      { host, "content-type": mime, "x-cos-security-token": security },
      string(credentials.encryptTmpSecretId),
      string(credentials.encryptTmpSecretKey),
      start,
      expires,
    );
    const url = `https://${host}${path}`;
    const response = await fetch(url, {
      method: "PUT",
      body: Uint8Array.from(bytes),
      headers: {
        Authorization: authorization,
        "Content-Type": mime,
        "x-cos-security-token": security,
      },
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(120000)]),
    });
    if (!response.ok)
      throw new Error("Yuanbao attachment upload failed. Try again.");
    const target = string(credentials.resourceUrl || url);
    const uuid = createHash("md5").update(bytes).digest("hex");
    if (attachment.kind === "image" || mime.startsWith("image/")) {
      const format: Record<string, number> = {
        "image/jpeg": 1,
        "image/jpg": 1,
        "image/gif": 2,
        "image/png": 3,
        "image/bmp": 4,
      };
      return {
        msg_type: "TIMImageElem",
        msg_content: {
          uuid,
          image_format: format[mime] || 255,
          image_info_array: [
            {
              type: 1,
              size: bytes.length,
              ...yuanbaoImageSize(bytes),
              url: target,
            },
          ],
        },
      };
    }
    return {
      msg_type: "TIMFileElem",
      msg_content: {
        uuid,
        file_name: attachment.name,
        file_size: bytes.length,
        url: target,
      },
    };
  }

  async send(message: ChannelMessage, reply: ChannelReply): Promise<void> {
    if (!reply.final) return;
    const timer = this.typingTimers.get(message.id);
    if (timer) clearInterval(timer);
    this.typingTimers.delete(message.id);
    if (!this.token) throw new Error("Connect Yuanbao before sending a reply.");
    const body: Json[] = reply.text
      ? [{ msg_type: "TIMTextElem", msg_content: { text: reply.text } }]
      : [];
    for (const attachment of reply.attachments || []) {
      try {
        body.push(await this.upload(attachment));
      } catch (error) {
        if (this.signal.aborted) throw error;
        if (attachment.url) {
          const url = this.normalizeUrl(attachment.url);
          const size = attachment.data?.byteLength || 0;
          if (
            attachment.kind === "image" ||
            attachment.mimeType?.startsWith("image/")
          )
            body.push({
              msg_type: "TIMImageElem",
              msg_content: {
                uuid: attachment.name,
                image_format:
                  attachment.mimeType === "image/png"
                    ? 3
                    : attachment.mimeType === "image/jpeg"
                      ? 1
                      : 255,
                image_info_array: [
                  {
                    type: 1,
                    size,
                    ...yuanbaoImageSize(attachment.data ?? Buffer.alloc(0)),
                    url,
                  },
                ],
              },
            });
          else
            body.push({
              msg_type: "TIMFileElem",
              msg_content: { file_name: attachment.name, file_size: size, url },
            });
        } else
          body.push({
            msg_type: "TIMTextElem",
            msg_content: {
              text: `[File: ${attachment.name} (local file upload failed)]`,
            },
          });
      }
    }
    if (!body.length) return;
    const slot = this.sendQueue
      .catch(() => {})
      .then(async () => {
        this.sendTimes = this.sendTimes.filter(
          (time) => time > Date.now() - 5000,
        );
        if (this.sendTimes.length >= 2)
          await new Promise<void>((resolve, reject) => {
            const abort = () => {
              clearTimeout(timer);
              reject(this.signal.reason);
            };
            const timer = setTimeout(
              () => {
                this.signal.removeEventListener("abort", abort);
                resolve();
              },
              Math.max(0, this.sendTimes[0] + 5000 - Date.now()),
            );
            this.signal.addEventListener("abort", abort, { once: true });
          });
        this.signal.throwIfAborted();
        this.sendTimes.push(Date.now());
      });
    this.sendQueue = slot;
    await slot;
    const id = `${message.group ? "grp" : "c2c"}_${this.next()}`;
    const payload = yuanbaoMessagePayload({
      id,
      from: this.token.bot,
      to: string(
        message.metadata?.group_code ||
          message.metadata?.reply_to_account ||
          message.conversationId,
      ),
      group: message.group,
      body,
      ref: string(message.metadata?.msg_id || message.id),
      privateGroup: string(message.metadata?.private_from_group_code),
    });
    try {
      const response = await this.request(
        message.group ? "send_group_message" : "send_c2c_message",
        BIZ,
        payload,
        true,
        id,
      );
      if (yuanbaoStatus(response))
        throw new Error(
          "Yuanbao could not deliver the reply. Check bot permissions and try again.",
        );
    } finally {
      await this.replyHeartbeat(message, true).catch(() => {});
    }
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
        scan: "",
        access: "",
        expires: Date.now() + 900000,
        controller,
      };
      this.setupState = state;
      const query = new URLSearchParams({
        instance_id: string(request.fields?.instance_id || `yomni-${hostname()}`),
        ip: string(request.fields?.ip || "127.0.0.1"),
        source: "tx_cloud_lighthouse",
        bot_type: "1",
      });
      const data = await this.json(
        `/api/v5/robotLogic/get-scan-bind-code?${query}`,
        undefined,
        {
          "User-Agent": "RobotManager/1.0",
          "X-Source": "robot_manager",
          Accept: "application/json",
        },
        AbortSignal.any([this.signal, controller.signal]),
      );
      if (!data.scan_code || !data.access_code || !data.scan_url)
        throw new Error(
          "Yuanbao could not create a QR code. Try again or enter credentials manually.",
        );
      if (this.setupState !== state || controller.signal.aborted)
        return { status: "cancelled" };
      state.scan = string(data.scan_code);
      state.access = string(data.access_code);
      state.expires = Date.now() + Number(data.expires_in || 900) * 1000;
      return {
        status: "pending",
        token: state.token,
        qrUrl: string(data.scan_url),
        verificationUrl: string(data.scan_url),
      };
    }
    const state = this.setupState;
    if (!state || request.token !== state.token || state.expires < Date.now())
      return { status: "expired" };
    const data = await this.json(
      "/api/v5/robotLogic/check-scan-bind-status",
      { scan_code: state.scan, access_code: state.access },
      { "X-Source": "robot_manager" },
      AbortSignal.any([this.signal, state.controller.signal]),
    );
    if (this.setupState !== state || state.controller.signal.aborted)
      return { status: "cancelled" };
    const status = Number(data.status || 0);
    if (status === 2) {
      if (!data.app_key || !data.app_secret)
        throw new Error("Yuanbao did not return app credentials. Scan again.");
      this.setupState = undefined;
      return {
        status: "success",
        fields: {
          app_key: string(data.app_key),
          app_secret: string(data.app_secret),
          api_domain: this.base,
          ws_url: this.wsUrl,
        },
      };
    }
    if (status === 3 || status === 4) {
      this.setupState = undefined;
      return { status: status === 3 ? "cancelled" : "expired" };
    }
    return { status: status === 1 ? "scanned" : "pending", token: state.token };
  }
}
