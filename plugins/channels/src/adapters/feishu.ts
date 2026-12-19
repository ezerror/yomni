import { randomUUID } from "node:crypto";
import type { WSClient } from "@larksuiteoapi/node-sdk";
import type {
  ChannelAdapterFactory,
  ChannelAttachment,
  ChannelMessage,
  ChannelSetupResult,
} from "../types";
import {
  adapterScope,
  attachmentBytes,
  blob,
  downloadBytes,
  field,
  jsonBody,
  object,
  requestJson,
  required,
  splitUtf8,
  type Json,
} from "./enterprise-common";

export function parseFeishuMessage(
  event: Json,
  botId: string,
  apiBase = "https://open.feishu.cn/open-apis",
): ChannelMessage | undefined {
  const data = object(event.event ?? event);
  const message = object(data.message);
  const sender = object(data.sender);
  if (sender.sender_type === "bot" || !message.message_id || !message.chat_id)
    return;
  let content: Json = {};
  try {
    content =
      typeof message.content === "string"
        ? object(JSON.parse(message.content))
        : object(message.content);
  } catch {
    return;
  }
  const texts: string[] = [];
  const attachments: ChannelAttachment[] = [];
  const resource = (
    key: string,
    kind: ChannelAttachment["kind"],
    name: string,
  ) => {
    if (!key) return;
    attachments.push({
      name,
      kind,
      url: `${apiBase}/im/v1/messages/${encodeURIComponent(message.message_id)}/resources/${encodeURIComponent(key)}?type=${kind === "image" ? "image" : "file"}`,
    });
  };
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const part of value) walk(part);
      return;
    }
    const item = object(value);
    if (item.title) texts.push(String(item.title));
    if (item.tag === "emotion")
      texts.push(`[${item.emoji_type || item.emoji || "emoji"}]`);
    if (typeof item.text === "string")
      texts.push(
        item.tag === "a" && item.href
          ? `[${item.text}](${item.href})`
          : item.text,
      );
    if (item.tag === "img")
      resource(String(item.image_key || ""), "image", "image.png");
    if (item.tag === "media")
      resource(
        String(item.file_key || ""),
        "file",
        String(item.file_name || "attachment"),
      );
    for (const [key, child] of Object.entries(item))
      if (["content", "zh_cn", "en_us"].includes(key)) walk(child);
  };
  if (message.message_type === "text") texts.push(String(content.text || ""));
  else if (message.message_type === "post") walk(content);
  else if (message.message_type === "image")
    resource(String(content.image_key || ""), "image", "image.png");
  else if (["file", "audio", "media"].includes(message.message_type))
    resource(
      String(content.file_key || ""),
      message.message_type === "audio"
        ? "audio"
        : message.message_type === "media"
          ? "video"
          : "file",
      String(content.file_name || "attachment"),
    );
  else if (message.message_type === "sticker")
    texts.push(
      content.file_key ? `[Sticker: ${content.file_key}]` : "[Sticker]",
    );
  else if (message.message_type === "interactive")
    texts.push(String(content.text || "[Interactive card]"));
  const mentions = Array.isArray(message.mentions) ? message.mentions : [];
  const botMentions = mentions.filter(
    (mention: Json) =>
      String(mention.id?.open_id || mention.open_id || "") === botId,
  );
  let text = texts.join("\n");
  for (const mention of botMentions)
    if (mention.key) text = text.replaceAll(String(mention.key), "");
  const group = message.chat_type === "group";
  if (!text.trim() && !attachments.length) return;
  return {
    id: String(message.message_id),
    conversationId: String(message.chat_id),
    threadId: message.thread_id ? String(message.thread_id) : undefined,
    senderId: String(
      sender.sender_id?.open_id || sender.sender_id?.user_id || "",
    ),
    text: text.trim(),
    group,
    mentioned: !group || botMentions.length > 0,
    attachments,
    metadata: { rootId: message.root_id },
  };
}
export const createFeishuAdapter: ChannelAdapterFactory = (account, host) => {
  const scope = adapterScope(host);
  const platform = () =>
    field(account, "platform") === "lark" ? "lark" : "feishu";
  // Loading the channel catalogue does not need the long-connection SDK.
  const connection = async () => {
    const { Domain, EventDispatcher, LoggerLevel, WSClient } =
      await import("@larksuiteoapi/node-sdk");
    const domain = platform() === "lark" ? Domain.Lark : Domain.Feishu;
    return { domain, EventDispatcher, LoggerLevel, WSClient };
  };
  const base = () =>
    `${platform() === "lark" ? "https://open.larksuite.com" : "https://open.feishu.cn"}/open-apis`;
  let accessToken = "";
  let expires = 0;
  let botId = "";
  let ws: WSClient | undefined;
  let tokenTask: Promise<string> | undefined;
  const token = async (): Promise<string> => {
    if (accessToken && Date.now() < expires) return accessToken;
    tokenTask ??= (async () => {
      const data = await requestJson(
        `${base()}/auth/v3/tenant_access_token/internal`,
        scope.signal,
        jsonBody({
          app_id: required(account, "app_id"),
          app_secret: required(account, "app_secret", "secret"),
        }),
      );
      if (!data.tenant_access_token)
        throw new Error(
          "Feishu did not return an access token. Check the application credentials.",
        );
      accessToken = String(data.tenant_access_token);
      expires =
        Date.now() + Math.max(1000, (Number(data.expire || 7200) - 60) * 1000);
      return accessToken;
    })().finally(() => {
      tokenTask = undefined;
    });
    return tokenTask;
  };
  const api = async (path: string, init: RequestInit = {}) =>
    requestJson(`${base()}${path}`, scope.signal, {
      ...init,
      headers: {
        ...object(init.headers),
        Authorization: `Bearer ${await token()}`,
      },
    });
  const validate = async () => {
    const data = await api("/bot/v3/info/");
    botId = String(data.bot?.open_id || data.data?.bot?.open_id || "");
    if (!botId)
      throw new Error("Enable the Feishu bot capability and reconnect.");
  };
  const edits = new Map<string, string>();
  const sessions = new Map<
    string,
    {
      controller: AbortController;
      result: ChannelSetupResult;
      error?: unknown;
      task?: Promise<void>;
    }
  >();
  const post = (text: string) =>
    JSON.stringify({ en_us: { content: [[{ tag: "md", text }]] } });
  const deliver = async (
    message: ChannelMessage,
    type: string,
    content: string,
  ) => {
    const payload = { msg_type: type, content, uuid: randomUUID() };
    let result: Json | undefined;
    if (message.id) {
      const response = await fetch(
        `${base()}/im/v1/messages/${encodeURIComponent(message.id)}/reply`,
        {
          ...jsonBody({
            ...payload,
            reply_in_thread: Boolean(message.threadId),
          }),
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${await token()}`,
          },
          signal: AbortSignal.any([scope.signal, AbortSignal.timeout(35000)]),
        },
      );
      if (!response.ok)
        throw new Error(
          "Feishu did not confirm the reply. Check this conversation before sending again.",
        );
      const data = object(await response.json());
      // Only an explicit unavailable source permits fallback. A transport error
      // may follow a successful send, so replaying it could duplicate the reply.
      if (Number(data.code) === 230002) result = undefined;
      else if (data.code !== undefined && Number(data.code) !== 0)
        throw new Error(
          "Feishu rejected the reply. Check account permissions and try again.",
        );
      else result = data;
    }
    if (!result)
      result = await api(
        "/im/v1/messages?receive_id_type=chat_id",
        jsonBody({ ...payload, receive_id: message.conversationId }),
      );
    if (!result.data?.message_id)
      throw new Error("Feishu returned no sent message ID.");
    return String(result.data.message_id);
  };
  return {
    async probe() {
      await validate();
      const { domain, EventDispatcher, LoggerLevel, WSClient } =
        await connection();
      scope.signal.throwIfAborted();
      const controller = new AbortController();
      const signal = AbortSignal.any([
        scope.signal,
        controller.signal,
        AbortSignal.timeout(25000),
      ]);
      let ready!: () => void, fail!: (error: unknown) => void;
      const result = new Promise<void>((resolve, reject) => {
        ready = resolve;
        fail = reject;
      });
      const abort = () =>
        fail(
          new Error("The Feishu connection check was cancelled or timed out."),
        );
      const value = new WSClient({
        appId: required(account, "app_id"),
        appSecret: required(account, "app_secret", "secret"),
        domain,
        loggerLevel: LoggerLevel.fatal,
        autoReconnect: false,
        handshakeTimeoutMs: 20000,
        onReady: ready,
        onError: fail,
      });
      signal.addEventListener("abort", abort, { once: true });
      try {
        signal.throwIfAborted();
        void value
          .start({ eventDispatcher: new EventDispatcher({}) })
          .catch(fail);
        await result;
      } finally {
        controller.abort();
        signal.removeEventListener("abort", abort);
        value.close({ force: true });
      }
    },
    async start() {
      if (ws) return;
      await validate();
      const { domain, EventDispatcher, LoggerLevel, WSClient } =
        await connection();
      scope.signal.throwIfAborted();
      if (ws) return;
      ws = new WSClient({
        appId: required(account, "app_id"),
        appSecret: required(account, "app_secret", "secret"),
        domain,
        loggerLevel: LoggerLevel.fatal,
        source: "yomni",
        handshakeTimeoutMs: 20000,
        onReady: () => {
          if (!scope.signal.aborted) host.status("connected");
        },
        onReconnecting: () => {
          if (!scope.signal.aborted) host.status("connecting");
        },
        onReconnected: () => {
          if (!scope.signal.aborted) host.status("connected");
        },
        onError: scope.report,
      });
      const dispatcher = new EventDispatcher({
        encryptKey: field(account, "encrypt_key"),
        verificationToken: field(account, "verification_token"),
      }).register({
        "im.message.receive_v1": async (event) => {
          // ACK promptly; the Yomni receive queue owns execution and durable deduplication.
          void (async () => {
            if (scope.signal.aborted) return;
            const message = parseFeishuMessage(event, botId, base());
            if (!message) return;
            for (const attachment of message.attachments ?? []) {
              attachment.data = await downloadBytes(
                attachment.url!,
                scope.signal,
                { Authorization: `Bearer ${await token()}` },
              );
              delete attachment.url;
            }
            if (!scope.signal.aborted) await host.receive(message);
          })().catch(scope.report);
        },
      });
      const value = ws;
      scope.signal.addEventListener(
        "abort",
        () => value.close({ force: true }),
        { once: true },
      );
      void value.start({ eventDispatcher: dispatcher }).catch(scope.report);
    },
    async stop() {
      scope.stop();
      ws?.close({ force: true });
      ws = undefined;
      for (const session of sessions.values()) session.controller.abort();
      await Promise.allSettled(
        [...sessions.values()].flatMap((session) =>
          session.task ? [session.task] : [],
        ),
      );
      sessions.clear();
      edits.clear();
    },
    async send(message, reply) {
      const key = reply.key || message.id;
      if (reply.text) {
        const chunks = splitUtf8(reply.text, 20000);
        const previous = edits.get(key);
        if (previous)
          await api(`/im/v1/messages/${encodeURIComponent(previous)}`, {
            ...jsonBody({ content: post(chunks[0]) }),
            method: "PATCH",
          });
        else edits.set(key, await deliver(message, "post", post(chunks[0])));
        if (reply.final)
          for (const text of chunks.slice(1))
            await deliver(message, "post", post(text));
      }
      if (!reply.final) return;
      edits.delete(key);
      for (const attachment of reply.attachments ?? []) {
        const image = attachment.kind === "image";
        const form = new FormData();
        if (image) form.set("image_type", "message");
        else {
          form.set(
            "file_type",
            attachment.kind === "audio"
              ? "opus"
              : attachment.kind === "video"
                ? "mp4"
                : "stream",
          );
          form.set("file_name", attachment.name);
        }
        form.set(
          image ? "image" : "file",
          blob(
            await attachmentBytes(attachment, scope.signal),
            attachment.mimeType,
          ),
          attachment.name,
        );
        const uploaded = await api(`/im/v1/${image ? "images" : "files"}`, {
          method: "POST",
          body: form,
        });
        const mediaKey = uploaded.data?.[image ? "image_key" : "file_key"];
        if (!mediaKey)
          throw new Error("Feishu did not accept the attachment upload.");
        await deliver(
          message,
          image ? "image" : attachment.kind === "audio" ? "audio" : "file",
          JSON.stringify({ [image ? "image_key" : "file_key"]: mediaKey }),
        );
      }
    },
    async setup(request) {
      if (request.action === "begin") {
        const { registerApp } = await import("@larksuiteoapi/node-sdk");
        scope.signal.throwIfAborted();
        for (const previous of sessions.values()) previous.controller.abort();
        sessions.clear();
        const token = randomUUID();
        const controller = new AbortController();
        const session = {
          controller,
          result: { status: "pending", token } as ChannelSetupResult,
          error: undefined as unknown,
          task: undefined as Promise<void> | undefined,
        };
        sessions.set(token, session);
        let ready!: () => void;
        let fail!: (error: unknown) => void;
        const qrReady = new Promise<void>((resolve, reject) => {
          ready = resolve;
          fail = reject;
        });
        session.task = registerApp({
          source: "yomni",
          domain:
            platform() === "lark"
              ? "accounts.larksuite.com"
              : "accounts.feishu.cn",
          signal: AbortSignal.any([scope.signal, controller.signal]),
          createOnly: true,
          appPreset: { name: "Yomni", desc: "Yomni conversation channel" },
          addons: {
            scopes: {
              tenant: [
                "im:message:send_as_bot",
                "im:message.p2p_msg:readonly",
                "im:message.group_at_msg:readonly",
                "im:resource",
              ],
            },
            events: { items: { tenant: ["im.message.receive_v1"] } },
          },
          onQRCodeReady(info) {
            session.result = {
              status: "pending",
              token,
              qrUrl: info.url,
              verificationUrl: info.url,
            };
            ready();
          },
        })
          .then((result) => {
            session.result = {
              status: "success",
              fields: {
                app_id: result.client_id,
                app_secret: result.client_secret,
                platform: result.user_info?.tenant_brand || platform(),
              },
            };
            ready();
          })
          .catch((error) => {
            const code = object(error).code;
            if (
              controller.signal.aborted ||
              scope.signal.aborted ||
              code === "abort"
            )
              session.result = { status: "cancelled" };
            else if (code === "expired_token")
              session.result = { status: "expired" };
            else {
              session.error = new Error(
                "Feishu app registration failed. Start the setup again.",
              );
            }
            fail(
              session.error ||
                new Error("Feishu setup ended before a QR code was created."),
            );
          });
        const timeout = setTimeout(() => {
          controller.abort();
          fail(new Error("Feishu setup timed out. Start the setup again."));
        }, 30000);
        try {
          await qrReady;
          return session.result;
        } finally {
          clearTimeout(timeout);
        }
      }
      const session = sessions.get(request.token || "");
      if (request.action === "cancel") {
        session?.controller.abort();
        sessions.delete(request.token || "");
        return { status: "cancelled" };
      }
      if (!session) return { status: "expired" };
      if (session.error) {
        sessions.delete(request.token!);
        throw session.error;
      }
      const result = session.result;
      if (result.status !== "pending" && result.status !== "scanned")
        sessions.delete(request.token!);
      return result;
    },
  };
};
