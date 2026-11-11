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
  requestJson,
  required,
  type Json,
} from "./enterprise-common";
import { createJsonGateway, probeJsonGateway } from "./gateway";
import { accountProxy } from "./account-proxy";
import { splitDiscordText } from "./discord-text";

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MIME_TYPES: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  flac: "audio/flac",
  opus: "audio/opus",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  zip: "application/zip",
};

export function parseDiscordMessage(
  data: Json,
  botId: string,
): ChannelMessage | undefined {
  const author = object(data.author);
  if (
    !data.id ||
    !data.channel_id ||
    author.bot ||
    data.webhook_id ||
    ![0, 19, undefined].includes(data.type)
  )
    return;
  const group = Boolean(data.guild_id);
  const mentioned =
    !group ||
    (Array.isArray(data.mentions) &&
      data.mentions.some((value: Json) => value.id === botId));
  const attachments: ChannelAttachment[] = (data.attachments ?? []).map(
    (value: Json) => {
      const mimeType = String(
        value.content_type ||
          MIME_TYPES[
            String(value.filename || "")
              .split(".")
              .at(-1)!
              .toLowerCase()
          ] ||
          "application/octet-stream",
      );
      return {
        name: String(value.filename || "attachment"),
        url: String(value.url || ""),
        mimeType,
        kind: mimeType.startsWith("image/")
          ? "image"
          : mimeType.startsWith("audio/")
            ? "audio"
            : mimeType.startsWith("video/")
              ? "video"
              : "file",
      };
    },
  );
  const text = String(data.content || "")
    .replace(new RegExp(`<@!?${botId}>`, "g"), "")
    .trim();
  if (!text && !attachments.length) return;
  return {
    id: String(data.id),
    conversationId: String(data.channel_id),
    senderId: String(author.id),
    senderName: String(author.global_name || author.username || ""),
    text,
    group,
    mentioned,
    attachments,
    metadata: { guildId: data.guild_id, parentChannelId: data.parent_id },
  };
}
function list(value: unknown): string[] {
  return (Array.isArray(value) ? value : String(value || "").split(/[,\s]+/))
    .map(String)
    .filter(Boolean);
}
export const createDiscordAdapter: ChannelAdapterFactory = (account, host) => {
  const scope = adapterScope(host);
  const proxy = accountProxy(account, scope.signal);
  let botId = "";
  let gatewayUrl = "";
  const token = () => required(account, "bot_token", "token");
  const headers = () => ({
    Authorization: `Bot ${token()}`,
    "Content-Type": "application/json",
  });
  const base = () =>
    field(account, "api_base") || "https://discord.com/api/v10";
  const api = (path: string, init: RequestInit = {}) =>
    requestJson(`${base()}${path}`, scope.signal, {
      ...init,
      ...proxy.request,
      headers: { ...headers(), ...object(init.headers) },
    });
  const validate = async () => {
    const me = await api("/users/@me");
    if (!me.id || !me.bot) throw new Error("Use a Discord bot token.");
    botId = String(me.id);
    const gateway = await api("/gateway/bot");
    if (!gateway.url) throw new Error("Discord did not provide a gateway URL.");
    gatewayUrl = `${gateway.url}/?v=10&encoding=json`;
  };
  const identify = async () => ({
    op: 2,
    d: {
      token: token(),
      intents: 1 | 512 | 4096 | 32768,
      properties: { os: process.platform, browser: "Yomni", device: "Yomni" },
    },
  });
  const socketOptions = proxy.websocket
    ? { agent: proxy.websocket }
    : undefined;
  const parents = new Map<string, Promise<string | undefined>>();
  const parentThread = (id: string) => {
    let result = parents.get(id);
    if (!result) {
      result = api(`/channels/${encodeURIComponent(id)}`)
        .then((channel) =>
          [10, 11, 12].includes(Number(channel.type)) && channel.parent_id
            ? String(channel.parent_id)
            : undefined,
        )
        .catch(() => undefined);
      if (parents.size >= 1024) parents.delete(parents.keys().next().value!);
      parents.set(id, result);
    }
    return result;
  };
  const gateway = createJsonGateway({
    signal: scope.signal,
    socketOptions,
    url: async () => {
      if (!gatewayUrl) await validate();
      return gatewayUrl;
    },
    identify,
    resume: async (session_id, seq) => ({
      op: 6,
      d: { token: token(), session_id, seq },
    }),
    ready: () => host.status("connected"),
    disconnected: () => host.status("connecting"),
    error: scope.report,
    async dispatch(type, data) {
      if (type !== "MESSAGE_CREATE" || scope.signal.aborted) return;
      const message = parseDiscordMessage(data, botId);
      if (!message) return;
      const allowedUsers = list(account.fields.allowed_user_ids);
      const allowedChannels = list(account.fields.allowed_channel_ids);
      if (message.group) {
        if (
          (account.fields.allow_all_channels ?? true) !== true &&
          !allowedChannels.includes(message.conversationId) &&
          !allowedChannels.includes(String(data.parent_id || ""))
        ) {
          if (!allowedChannels.length) return;
          const parent = await parentThread(message.conversationId);
          if (!parent || !allowedChannels.includes(parent)) return;
          message.metadata = { ...message.metadata, parentChannelId: parent };
        }
      } else if (!allowedUsers.includes(message.senderId)) return;
      if (
        (data.attachments ?? []).some(
          (value: Json) => Number(value.size) > MAX_ATTACHMENT_BYTES,
        )
      )
        throw new Error("Discord attachment exceeds 25 MiB.");
      for (const attachment of message.attachments ?? []) {
        attachment.data = await downloadBytes(
          attachment.url!.startsWith("//")
            ? `https:${attachment.url}`
            : attachment.url!,
          scope.signal,
          undefined,
          proxy.request,
          MAX_ATTACHMENT_BYTES,
        );
        delete attachment.url;
      }
      if (!scope.signal.aborted) await host.receive(message);
    },
  });
  const edits = new Map<string, string[]>();
  return {
    async start() {
      try {
        await validate();
      } catch {
        throw new Error(
          "Discord connection failed. Check the bot token, Message Content intent and proxy settings.",
        );
      }
      gateway.start();
    },
    async stop() {
      scope.stop();
      await gateway.stop();
      edits.clear();
      parents.clear();
    },
    async probe() {
      try {
        await validate();
        await probeJsonGateway({
          signal: scope.signal,
          socketOptions,
          url: async () => gatewayUrl,
          identify,
        });
      } catch {
        throw new Error(
          "Discord connection failed. Check the bot token, Message Content intent and proxy settings.",
        );
      }
    },
    async typing(message) {
      await api(
        `/channels/${encodeURIComponent(message.conversationId)}/typing`,
        { method: "POST" },
      );
    },
    async send(message, reply) {
      const path = `/channels/${encodeURIComponent(message.conversationId)}/messages`;
      const key = reply.key || message.id;
      const previous = edits.get(key) ?? [];
      const next: string[] = [];
      for (const [index, content] of splitDiscordText(reply.text).entries()) {
        const sent = await api(
          previous[index] ? `${path}/${previous[index]}` : path,
          {
            ...jsonBody({ content, allowed_mentions: { parse: [] } }),
            method: previous[index] ? "PATCH" : "POST",
          },
        );
        if (!sent.id) throw new Error("Discord returned no sent message ID.");
        next.push(String(sent.id));
      }
      for (const id of previous.slice(next.length))
        await api(`${path}/${encodeURIComponent(id)}`, { method: "DELETE" });
      edits.set(key, next);
      if (reply.final) {
        for (const attachment of reply.attachments ?? []) {
          try {
            const bytes =
              attachment.data ??
              (attachment.url
                ? await downloadBytes(
                    attachment.url.startsWith("//")
                      ? `https:${attachment.url}`
                      : attachment.url,
                    scope.signal,
                    undefined,
                    proxy.request,
                    MAX_ATTACHMENT_BYTES,
                  )
                : undefined);
            if (!bytes)
              throw new Error("The attachment has no readable content.");
            const form = new FormData();
            form.set(
              "payload_json",
              JSON.stringify({
                allowed_mentions: { parse: [] },
                attachments: [{ id: 0, filename: attachment.name }],
              }),
            );
            form.set(
              "files[0]",
              blob(bytes, attachment.mimeType),
              attachment.name,
            );
            const result = await requestJson(`${base()}${path}`, scope.signal, {
              ...proxy.request,
              method: "POST",
              headers: { Authorization: `Bot ${token()}` },
              body: form,
            });
            if (!result.id) throw new Error("Discord attachment send failed.");
          } catch {
            scope.signal.throwIfAborted();
            await api(
              path,
              jsonBody({
                content: "[Attachment upload failed]",
                allowed_mentions: { parse: [] },
              }),
            );
          }
        }
        edits.delete(key);
      }
    },
  };
};
