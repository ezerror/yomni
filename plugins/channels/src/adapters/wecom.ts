import { randomUUID } from "node:crypto";
import type {
  WSClient,
  WsFrame,
  WeComMediaType,
} from "@wecom/aibot-node-sdk";
import type {
  ChannelAdapterFactory,
  ChannelAttachment,
  ChannelMessage,
} from "../types";
import {
  adapterScope,
  attachmentBytes,
  field,
  object,
  requestJson,
  required,
  splitUtf8,
  type Json,
} from "./enterprise-common";

export function parseWecomMessage(frame: Json): ChannelMessage | undefined {
  const data = object(frame.body);
  const sender = String(data.from?.userid || data.from?.user_id || "");
  if (!data.msgid || !sender || data.msgtype === "event") return;
  const texts: string[] = [];
  const attachments: ChannelAttachment[] = [];
  const aesKeys: Record<string, string> = {};
  const part = (kind: string, value: Json) => {
    if (kind === "text" || (kind === "voice" && value.content)) {
      if (value.content) texts.push(String(value.content));
      return;
    }
    if (!value.url) return;
    const url = String(value.url);
    attachments.push({
      name: String(value.file_name || value.filename || kind),
      url,
      kind:
        kind === "voice"
          ? "audio"
          : ["image", "video"].includes(kind)
            ? (kind as "image" | "video")
            : "file",
    });
    if (value.aeskey || value.aes_key)
      aesKeys[url] = String(value.aeskey || value.aes_key);
  };
  if (data.msgtype === "mixed")
    for (const item of data.mixed?.msg_item ?? [])
      part(String(item.msgtype), object(item[item.msgtype]));
  else part(String(data.msgtype), object(data[data.msgtype]));
  const group = data.chattype === "group";
  if (!texts.length && !attachments.length) return;
  return {
    id: String(data.msgid),
    conversationId: String(data.chatid || sender),
    senderId: sender,
    text: texts.join("\n"),
    group,
    mentioned: true,
    attachments,
    metadata: { frame, aesKeys, responseUrl: data.response_url },
  };
}
export const createWecomAdapter: ChannelAdapterFactory = (account, host) => {
  const scope = adapterScope(host);
  let client: WSClient | undefined;
  const sessions = new Map<string, { scode: string; expires: number }>();
  const streams = new Map<string, string>();
  const create = async () => {
    const { WSClient } = await import("@wecom/aibot-node-sdk");
    scope.signal.throwIfAborted();
    return new WSClient({
      botId: required(account, "bot_id"),
      secret: required(account, "secret"),
      wsUrl: field(account, "websocket_url", "ws_url") || undefined,
      maxReconnectAttempts: -1,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
  };
  const authenticate = (value: WSClient): Promise<void> =>
    new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () =>
          finish(
            new Error("WeCom connection timed out. Check the bot credentials."),
          ),
        20000,
      );
      const finish = (error?: unknown) => {
        clearTimeout(timeout);
        value.off("authenticated", ready);
        value.off("error", fail);
        scope.signal.removeEventListener("abort", abort);
        error ? reject(error) : resolve();
      };
      const ready = () => finish();
      const fail = (error: Error) => finish(error);
      const abort = () => {
        value.disconnect();
        finish(new Error("WeCom connection cancelled."));
      };
      value.once("authenticated", ready);
      value.once("error", fail);
      scope.signal.addEventListener("abort", abort, { once: true });
      if (scope.signal.aborted) abort();
      else value.connect();
    });
  return {
    async probe() {
      const value = await create();
      try {
        await authenticate(value);
      } finally {
        value.disconnect();
      }
    },
    async start() {
      if (client) return;
      const value = await create();
      if (client || scope.signal.aborted) {
        value.disconnect();
        return;
      }
      client = value;
      scope.signal.addEventListener("abort", () => value.disconnect(), {
        once: true,
      });
      value.on("error", scope.report);
      value.on("authenticated", () => {
        if (!scope.signal.aborted) host.status("connected");
      });
      value.on("disconnected", () => {
        if (!scope.signal.aborted) host.status("connecting");
      });
      value.on("message", (frame: WsFrame) => {
        void (async () => {
          if (scope.signal.aborted) return;
          const message = parseWecomMessage(frame);
          if (!message) return;
          const users = Array.isArray(account.fields.allow_from)
            ? account.fields.allow_from.map(String)
            : [];
          const groups = Array.isArray(account.fields.group_allow_from)
            ? account.fields.group_allow_from.map(String)
            : [];
          if (users.length && !users.includes(message.senderId)) return;
          if (
            message.group &&
            groups.length &&
            !groups.includes(message.conversationId)
          )
            return;
          for (const attachment of message.attachments ?? []) {
            const aes = object(message.metadata?.aesKeys)[attachment.url!];
            if (!aes) continue;
            const downloaded = await value.downloadFile(
              attachment.url!,
              String(aes),
            );
            attachment.data = new Uint8Array(downloaded.buffer);
            if (downloaded.filename) attachment.name = downloaded.filename;
            delete attachment.url;
          }
          if (!scope.signal.aborted) await host.receive(message);
        })().catch(scope.report);
      });
      try {
        await authenticate(value);
      } catch (error) {
        value.disconnect();
        client = undefined;
        throw error;
      }
    },
    async stop() {
      scope.stop();
      client?.disconnect();
      client = undefined;
      sessions.clear();
      streams.clear();
    },
    async send(message, reply) {
      scope.signal.throwIfAborted();
      if (!client)
        throw new Error("Reconnect the WeCom account before replying.");
      const frame = object(message.metadata?.frame);
      const key = reply.key || message.id;
      const streamId = streams.get(key) || randomUUID();
      streams.set(key, streamId);
      if (reply.text) {
        const chunks = splitUtf8(reply.text, 18000);
        if (frame.headers) {
          await client.replyStream(
            frame as WsFrame,
            streamId,
            chunks[0],
            reply.final,
          );
          if (reply.final)
            for (const content of chunks.slice(1))
              await client.sendMessage(message.conversationId, {
                msgtype: "markdown",
                markdown: { content },
              });
        } else if (reply.final)
          for (const content of chunks)
            await client.sendMessage(message.conversationId, {
              msgtype: "markdown",
              markdown: { content },
            });
      }
      if (!reply.final) return;
      streams.delete(key);
      for (const attachment of reply.attachments ?? []) {
        const kind: WeComMediaType =
          attachment.kind === "audio"
            ? "voice"
            : attachment.kind === "image" || attachment.kind === "video"
              ? attachment.kind
              : "file";
        const result = await client.uploadMedia(
          Buffer.from(await attachmentBytes(attachment, scope.signal)),
          { type: kind, filename: attachment.name },
        );
        if (!result.media_id)
          throw new Error("WeCom returned no attachment media ID.");
        // Finish the callback's text stream first, then send media to that same chat.
        if (!reply.text && frame.headers)
          await client.replyMedia(frame as WsFrame, kind, result.media_id);
        else
          await client.sendMediaMessage(
            message.conversationId,
            kind,
            result.media_id,
          );
      }
    },
    async setup(request) {
      if (request.action === "begin") {
        sessions.clear();
        const platform =
          process.platform === "win32"
            ? 2
            : process.platform === "darwin"
              ? 1
              : 3;
        const data = object(
          (
            await requestJson(
              `https://work.weixin.qq.com/ai/qc/generate?source=yomni&plat=${platform}`,
              scope.signal,
            )
          ).data,
        );
        if (!data.scode || !data.auth_url)
          throw new Error("WeCom did not create a QR binding task.");
        const token = randomUUID();
        sessions.set(token, {
          scode: String(data.scode),
          expires: Date.now() + 480000,
        });
        return { status: "pending", token, qrUrl: String(data.auth_url) };
      }
      if (request.action === "cancel") {
        sessions.delete(request.token || "");
        return { status: "cancelled" };
      }
      const session = sessions.get(request.token || "");
      if (!session || session.expires < Date.now()) {
        sessions.delete(request.token || "");
        return { status: "expired" };
      }
      const data = object(
        (
          await requestJson(
            `https://work.weixin.qq.com/ai/qc/query_result?${new URLSearchParams({ scode: session.scode })}`,
            scope.signal,
          )
        ).data,
      );
      if (data.status === "success") {
        const bot = object(data.bot_info);
        if (!bot.botid || !bot.secret)
          throw new Error("WeCom binding returned incomplete credentials.");
        sessions.delete(request.token!);
        return {
          status: "success",
          fields: { bot_id: String(bot.botid), secret: String(bot.secret) },
        };
      }
      if (["expired", "cancelled"].includes(data.status)) {
        sessions.delete(request.token!);
        return { status: data.status };
      }
      return {
        status: data.status === "scanned" ? "scanned" : "pending",
        token: request.token,
      };
    },
  };
};
