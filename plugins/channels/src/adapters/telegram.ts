import type {
  ChannelAdapterFactory,
  ChannelAttachment,
  ChannelMessage,
} from "../types";
import {
  adapterScope,
  blob,
  downloadBytes,
  field,
  jsonBody,
  object,
  pause,
  requestJson,
  required,
  splitText,
  type Json,
} from "./enterprise-common";
import { accountProxy } from "./account-proxy";
import { markdownToTelegramHtml } from "./telegram-format";

class TelegramFormattingError extends Error {}

export function parseTelegramMessage(
  raw: Json,
  username = "",
): ChannelMessage | undefined {
  const message = object(raw.message ?? raw.edited_message);
  const chat = object(message.chat);
  const sender = object(message.from);
  if (!message.message_id || !chat.id || sender.is_bot) return;
  const originalText = String(message.text ?? message.caption ?? "");
  // Entity metadata is optional on both text and captions. Match only the
  // leading command token, leaving its arguments and body mentions untouched.
  const addressed = originalText.match(
    /^(\s*\/[a-z0-9_]+)@([a-z0-9_]+)(?=\s|$)/i,
  );
  if (
    addressed &&
    (!username || addressed[2].toLowerCase() !== username.toLowerCase())
  )
    return;
  const text = addressed
    ? addressed[1] + originalText.slice(addressed[0].length)
    : originalText;
  const group = chat.type === "group" || chat.type === "supergroup";
  const attachments: ChannelAttachment[] = [];
  for (const key of ["photo", "document", "video", "voice", "audio"] as const) {
    const media = object(
      key === "photo" ? message.photo?.at(-1) : message[key],
    );
    if (media.file_id)
      attachments.push({
        name: String(
          media.file_name ||
            `${key}-${message.message_id}${key === "photo" ? ".jpg" : ""}`,
        ),
        kind:
          key === "photo"
            ? "image"
            : key === "voice" || key === "audio"
              ? "audio"
              : key === "video"
                ? "video"
                : "file",
        mimeType:
          media.mime_type || (key === "photo" ? "image/jpeg" : undefined),
        url: `telegram-file:${media.file_id}`,
      });
  }
  if (!text && !attachments.length) return;
  return {
    id: String(raw.update_id ?? `${chat.id}:${message.message_id}`),
    conversationId: String(chat.id),
    threadId: message.message_thread_id
      ? String(message.message_thread_id)
      : undefined,
    senderId: String(sender.id ?? chat.id),
    senderName: [sender.first_name, sender.last_name].filter(Boolean).join(" "),
    text,
    group,
    mentioned:
      !group ||
      Boolean(addressed) ||
      Boolean(
        username && text.toLowerCase().includes(`@${username.toLowerCase()}`),
      ) ||
      Boolean(message.reply_to_message?.from?.is_bot),
    attachments,
    metadata: { messageId: message.message_id },
  };
}

export const createTelegramAdapter: ChannelAdapterFactory = (account, host) => {
  const scope = adapterScope(host);
  const proxy = accountProxy(account, scope.signal);
  const token = () => required(account, "bot_token", "token");
  const base = () =>
    `${field(account, "api_base", "base_url") || "https://api.telegram.org"}/bot${token()}`;
  const calls = async (method: string, value: unknown = {}): Promise<Json> => {
    const result = await requestJson(`${base()}/${method}`, scope.signal, {
      ...jsonBody(value),
      ...proxy.request,
    });
    if (!result.ok) {
      if (
        result.error_code === 400 &&
        /parse entities|entity|parse_mode|unsupported start tag/i.test(
          String(result.description || ""),
        )
      )
        throw new TelegramFormattingError(
          "Telegram rejected the message formatting.",
        );
      throw new Error(
        "Telegram rejected this request. Check the bot token and permissions.",
      );
    }
    return object(result.result);
  };
  const edits = new Map<string, number[]>();
  const lastTexts = new Map<string, string>();
  let task: Promise<void> | undefined;
  let username = "";
  let offset = 0;
  const formatted = async (method: string, common: Json, text: string) => {
    try {
      return await calls(method, {
        ...common,
        text: markdownToTelegramHtml(text),
        parse_mode: "HTML",
      });
    } catch (error) {
      scope.signal.throwIfAborted();
      if (!(error instanceof TelegramFormattingError)) throw error;
      return calls(method, { ...common, text });
    }
  };
  const probe = async () => {
    username = String((await calls("getMe")).username || "");
  };
  const poll = async () => {
    while (!scope.signal.aborted) {
      try {
        const data = await requestJson(`${base()}/getUpdates`, scope.signal, {
          ...jsonBody({
            offset,
            timeout: 25,
            allowed_updates: ["message", "edited_message"],
          }),
          ...proxy.request,
        });
        if (!data.ok || !Array.isArray(data.result))
          throw new Error("Telegram polling failed.");
        host.status("connected");
        for (const raw of data.result) {
          scope.signal.throwIfAborted();
          const message = parseTelegramMessage(object(raw), username);
          if (message) {
            for (const attachment of message.attachments ?? []) {
              const file = await calls("getFile", {
                file_id: attachment.url!.slice("telegram-file:".length),
              });
              if (!file.file_path)
                throw new Error("Telegram did not provide an attachment path.");
              // Tokens never enter the durable route or attachment URL.
              attachment.data = await downloadBytes(
                `${field(account, "api_base", "base_url") || "https://api.telegram.org"}/file/bot${token()}/${file.file_path}`,
                scope.signal,
                undefined,
                proxy.request,
              );
              delete attachment.url;
            }
            if (!scope.signal.aborted) await host.receive(message);
          }
          offset = Math.max(offset, Number(raw.update_id) + 1);
        }
      } catch (error) {
        if (scope.signal.aborted) return;
        scope.report(error);
        await pause(3000, scope.signal);
      }
    }
  };
  return {
    async start() {
      if (task) return;
      await probe();
      // Polling cannot coexist with a previously configured webhook. Never discard pending updates.
      await calls("deleteWebhook", { drop_pending_updates: false });
      host.status("connected");
      task = poll().catch(scope.report);
    },
    async stop() {
      scope.stop();
      await task;
      edits.clear();
    },
    probe,
    async typing(message) {
      if (account.fields.show_typing === false) return;
      await calls("sendChatAction", {
        chat_id: message.conversationId,
        message_thread_id: message.threadId
          ? Number(message.threadId)
          : undefined,
        action: "typing",
      });
    },
    async send(message, reply) {
      scope.signal.throwIfAborted();
      const key = reply.key || message.id;
      const previous = edits.get(key) ?? [];
      const chunks = splitText(reply.text, 4000);
      const ids: number[] = [];
      for (const [index, text] of chunks.entries()) {
        const common = {
          chat_id: message.conversationId,
          message_thread_id: message.threadId
            ? Number(message.threadId)
            : undefined,
        };
        if (previous[index]) {
          try {
            await formatted(
              "editMessageText",
              {
                ...common,
                message_id: previous[index],
              },
              text,
            );
          } catch (error) {
            // Telegram rejects unchanged edits; compare locally before deciding it is an error.
            if (lastTexts.get(`${key}:${index}`) !== text) throw error;
          }
          ids.push(previous[index]);
        } else {
          const sent = await formatted("sendMessage", common, text);
          if (!sent.message_id)
            throw new Error("Telegram returned no sent message ID.");
          ids.push(Number(sent.message_id));
        }
        lastTexts.set(`${key}:${index}`, text);
      }
      for (const id of previous.slice(chunks.length))
        await calls("deleteMessage", {
          chat_id: message.conversationId,
          message_id: id,
        });
      edits.set(key, ids);
      if (reply.final) {
        for (const attachment of reply.attachments ?? []) {
          const kind =
            attachment.kind === "image"
              ? "photo"
              : attachment.kind === "audio"
                ? "audio"
                : attachment.kind === "video"
                  ? "video"
                  : "document";
          const form = new FormData();
          form.set("chat_id", message.conversationId);
          if (message.threadId) form.set("message_thread_id", message.threadId);
          const bytes =
            attachment.data ??
            (attachment.url
              ? await downloadBytes(
                  attachment.url,
                  scope.signal,
                  undefined,
                  proxy.request,
                )
              : undefined);
          if (!bytes)
            throw new Error("The attachment has no readable content.");
          if (bytes.byteLength > 50 * 1024 * 1024)
            throw new Error(
              "Telegram attachment exceeds the 50 MB channel limit.",
            );
          form.set(kind, blob(bytes, attachment.mimeType), attachment.name);
          const response = await requestJson(
            `${base()}/send${kind[0].toUpperCase()}${kind.slice(1)}`,
            scope.signal,
            { ...proxy.request, method: "POST", body: form },
          );
          if (!response.ok) throw new Error("Telegram attachment send failed.");
        }
        edits.delete(key);
        for (
          let index = 0;
          index < Math.max(previous.length, ids.length);
          index++
        )
          lastTexts.delete(`${key}:${index}`);
      }
    },
  };
};
