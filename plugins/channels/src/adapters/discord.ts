import type {
  ChannelAdapterFactory,
  ChannelAttachment,
  ChannelMessage,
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
  splitText,
  type Json,
} from "./enterprise-common";
import { createJsonGateway, probeJsonGateway } from "./gateway";
import { accountProxy } from "./account-proxy";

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
    (value: Json) => ({
      name: String(value.filename || "attachment"),
      url: String(value.url || ""),
      mimeType: value.content_type,
      kind: String(value.content_type).startsWith("image/")
        ? "image"
        : String(value.content_type).startsWith("audio/")
          ? "audio"
          : String(value.content_type).startsWith("video/")
            ? "video"
            : "file",
    }),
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
      properties: { os: process.platform, browser: "PAL", device: "PAL" },
    },
  });
  const socketOptions = proxy.websocket
    ? { agent: proxy.websocket }
    : undefined;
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
        )
          return;
      } else if (!allowedUsers.includes(message.senderId)) return;
      for (const attachment of message.attachments ?? []) {
        attachment.data = await downloadBytes(
          attachment.url!,
          scope.signal,
          undefined,
          proxy.request,
        );
        delete attachment.url;
      }
      if (!scope.signal.aborted) await host.receive(message);
    },
  });
  const edits = new Map<string, string[]>();
  return {
    async start() {
      await validate();
      gateway.start();
    },
    async stop() {
      scope.stop();
      await gateway.stop();
      edits.clear();
    },
    async probe() {
      await validate();
      await probeJsonGateway({
        signal: scope.signal,
        socketOptions,
        url: async () => gatewayUrl,
        identify,
      });
    },
    async send(message, reply) {
      const path = `/channels/${encodeURIComponent(message.conversationId)}/messages`;
      const key = reply.key || message.id;
      const previous = edits.get(key) ?? [];
      const next: string[] = [];
      for (const [index, content] of splitText(reply.text, 1900).entries()) {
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
      edits.set(key, next);
      if (reply.final) {
        for (const attachment of reply.attachments ?? []) {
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
            blob(
              await attachmentBytes(attachment, scope.signal),
              attachment.mimeType,
            ),
            attachment.name,
          );
          const result = await requestJson(`${base()}${path}`, scope.signal, {
            ...proxy.request,
            method: "POST",
            headers: { Authorization: `Bot ${token()}` },
            body: form,
          });
          if (!result.id) throw new Error("Discord attachment send failed.");
        }
        edits.delete(key);
      }
    },
  };
};
