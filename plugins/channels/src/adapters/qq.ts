import { createDecipheriv, randomBytes, randomUUID } from "node:crypto";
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
  field,
  jsonBody,
  object,
  requestJson,
  required,
  splitText,
  type Json,
} from "./enterprise-common";
import { createJsonGateway, probeJsonGateway } from "./gateway";

export function decryptQqSecret(
  encryptedSecret: string,
  key: Uint8Array,
): string {
  const encrypted = Buffer.from(encryptedSecret, "base64");
  if (key.length !== 32 || encrypted.length < 29)
    throw new Error("QQ returned invalid encrypted credentials.");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    encrypted.subarray(0, 12),
  );
  decipher.setAuthTag(encrypted.subarray(-16));
  return Buffer.concat([
    decipher.update(encrypted.subarray(12, -16)),
    decipher.final(),
  ]).toString("utf8");
}
export function parseQqMessage(
  type: string,
  data: Json,
  botId: string,
): ChannelMessage | undefined {
  if (
    ![
      "AT_MESSAGE_CREATE",
      "MESSAGE_CREATE",
      "DIRECT_MESSAGE_CREATE",
      "C2C_MESSAGE_CREATE",
      "GROUP_AT_MESSAGE_CREATE",
      "GROUP_MESSAGE_CREATE",
    ].includes(type)
  )
    return;
  const author = object(data.author);
  if (author.bot) return;
  const kind =
    type === "C2C_MESSAGE_CREATE"
      ? "c2c"
      : type.startsWith("GROUP_")
        ? "group"
        : type === "DIRECT_MESSAGE_CREATE"
          ? "direct"
          : "channel";
  const sender = String(
    (kind === "c2c"
      ? author.user_openid || author.id || data.user_openid
      : kind === "group"
        ? author.member_openid || author.id
        : author.id || author.user_openid) || "",
  );
  const destination = String(
    (kind === "group"
      ? data.group_openid || data.group_id
      : kind === "c2c"
        ? sender
        : kind === "direct"
          ? data.guild_id
          : data.channel_id) || "",
  );
  if (!data.id || !destination || !sender) return;
  const attachments: ChannelAttachment[] = [];
  let text = String(data.content || "");
  text = text.replace(
    /<qq(img|audio|video|file)\s+[^>]*?src\s*=\s*["']([^"']+)["'][^>]*>/gi,
    (_all, kind: string, url: string) => {
      attachments.push({
        name: kind,
        kind: kind === "img" ? "image" : (kind as ChannelAttachment["kind"]),
        url,
      });
      return "";
    },
  );
  const mentioned =
    kind === "c2c" ||
    kind === "direct" ||
    type === "GROUP_AT_MESSAGE_CREATE" ||
    type === "AT_MESSAGE_CREATE" ||
    (data.mentions ?? []).some(
      (value: Json) => value.is_you || String(value.id) === botId,
    );
  text = text.replace(new RegExp(`<@!?${botId}>\\s*`, "g"), "").trim();
  for (const value of data.attachments ?? []) {
    if (value.asr_refer_text) {
      text += `${text ? "\n" : ""}${value.asr_refer_text}`;
      continue;
    }
    let url = String(value.voice_wav_url || value.url || "");
    if (!url) continue;
    if (url.startsWith("//")) url = `https:${url}`;
    else if (!/^https?:/.test(url)) url = `https://${url}`;
    const mime = String(value.content_type || "");
    attachments.push({
      name: String(value.filename || value.file_name || "attachment"),
      url,
      mimeType: mime.includes("/") ? mime : undefined,
      kind: mime.startsWith("image/")
        ? "image"
        : mime.startsWith("video/")
          ? "video"
          : mime.startsWith("audio/") || value.voice_wav_url
            ? "audio"
            : "file",
    });
  }
  return {
    id: String(data.id),
    conversationId: `${kind}:${destination}`,
    senderId: sender,
    senderName: String(author.username || ""),
    text,
    group: kind === "group" || kind === "channel",
    mentioned,
    attachments,
    metadata: { kind, destination, guildId: data.guild_id },
  };
}
export const createQqAdapter: ChannelAdapterFactory = (account, host) => {
  const scope = adapterScope(host);
  let accessToken = "";
  let expiresAt = 0;
  let tokenTask: Promise<string> | undefined;
  const token = async (): Promise<string> => {
    if (accessToken && Date.now() < expiresAt) return accessToken;
    if (!tokenTask)
      tokenTask = (async () => {
        const value = await requestJson(
          "https://bots.qq.com/app/getAppAccessToken",
          scope.signal,
          jsonBody({
            appId: required(account, "app_id"),
            clientSecret: required(account, "secret", "app_secret"),
          }),
        );
        if (!value.access_token)
          throw new Error(
            "QQ did not provide an access token. Check the application credentials.",
          );
        accessToken = String(value.access_token);
        expiresAt =
          Date.now() +
          Math.max(1000, (Number(value.expires_in || 7200) - 60) * 1000);
        return accessToken;
      })().finally(() => {
        tokenTask = undefined;
      });
    return tokenTask;
  };
  const base = () =>
    field(account, "api_base") ||
    (account.fields.sandbox
      ? "https://sandbox.api.sgroup.qq.com"
      : "https://api.sgroup.qq.com");
  const api = async (path: string, value?: unknown) => {
    const init = value === undefined ? {} : jsonBody(value);
    const invoke = async () =>
      requestJson(`${base()}${path}`, scope.signal, {
        ...init,
        headers: {
          ...object(init.headers),
          Authorization: `QQBot ${await token()}`,
        },
      });
    try {
      return await invoke();
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("(401)"))
        throw error;
      accessToken = "";
      expiresAt = 0;
      return invoke();
    }
  };
  const gatewayUrl = async () => {
    const result = await api("/gateway/bot");
    if (!result.url) throw new Error("QQ did not provide a gateway URL.");
    return String(result.url);
  };
  const identify = async () => ({
    op: 2,
    d: {
      token: `QQBot ${await token()}`,
      intents: Number(
        account.fields.intents ?? (1 << 30) | (1 << 25) | (1 << 12) | 2,
      ),
      shard: [0, 1],
    },
  });
  const gateway = createJsonGateway({
    signal: scope.signal,
    url: gatewayUrl,
    identify,
    resume: async (session_id, seq) => ({
      op: 6,
      d: { token: `QQBot ${await token()}`, session_id, seq },
    }),
    ready: () => host.status("connected"),
    disconnected: () => {
      accessToken = "";
      expiresAt = 0;
      host.status("connecting");
    },
    error: scope.report,
    async dispatch(type, data) {
      const message = parseQqMessage(type, data, field(account, "app_id"));
      if (message && !scope.signal.aborted) await host.receive(message);
    },
  });
  const setupSessions = new Map<
    string,
    { taskId: string; key: Buffer; expires: number }
  >();
  const streams = new Map<
    string,
    { sequence: number; index: number; id?: string }
  >();
  const replySequences = new Map<string, number>();
  let sequence = 0;
  const nextReplySequence = (id: string) => {
    const next = ((replySequences.get(id) || 0) + 1) % 65536;
    replySequences.delete(id);
    replySequences.set(id, next);
    if (replySequences.size > 1000)
      replySequences.delete(replySequences.keys().next().value!);
    return next;
  };
  const endpoint = (message: ChannelMessage) => {
    const kind = message.metadata?.kind;
    const destination = encodeURIComponent(
      String(message.metadata?.destination || ""),
    );
    if (!destination) throw new Error("QQ reply destination is unavailable.");
    return kind === "c2c"
      ? `/v2/users/${destination}`
      : kind === "group"
        ? `/v2/groups/${destination}`
        : kind === "direct"
          ? `/dms/${destination}`
          : `/channels/${destination}`;
  };
  return {
    async start() {
      await gatewayUrl();
      gateway.start();
    },
    async stop() {
      scope.stop();
      setupSessions.clear();
      streams.clear();
      replySequences.clear();
      await gateway.stop();
    },
    async probe() {
      await probeJsonGateway({
        signal: scope.signal,
        url: gatewayUrl,
        identify,
      });
    },
    async send(message, reply) {
      const path = endpoint(message);
      const key = reply.key || message.id;
      const stream =
        message.metadata?.kind === "c2c" && account.responseMode === "stream";
      if (stream && reply.text) {
        let state = streams.get(key);
        if (!state) {
          state = { sequence: ++sequence % 65536, index: 0 };
          streams.set(key, state);
        }
        const result = await api(`${path}/stream_messages`, {
          input_mode: "replace",
          input_state: reply.final ? 10 : 1,
          content_type: "markdown",
          content_raw:
            reply.final && !reply.text.endsWith("\n")
              ? `${reply.text}\n`
              : reply.text,
          event_id: message.id,
          msg_id: message.id,
          msg_seq: state.sequence,
          index: state.index++,
          stream_msg_id: state.id,
        });
        state.id =
          String(result.id || result.stream_msg_id || state.id || "") ||
          undefined;
      } else if (reply.final && reply.text) {
        for (const content of splitText(reply.text, 4000))
          await api(`${path}/messages`, {
            content,
            msg_id: message.id,
            msg_type: 0,
            msg_seq: nextReplySequence(message.id),
          });
      }
      if (!reply.final) return;
      streams.delete(key);
      for (const attachment of reply.attachments ?? []) {
        const fileType =
          attachment.kind === "image"
            ? 1
            : attachment.kind === "video"
              ? 2
              : attachment.kind === "audio"
                ? 3
                : 4;
        if (
          message.metadata?.kind === "group" ||
          message.metadata?.kind === "c2c"
        ) {
          const options = {
            file_type: fileType,
            srv_send_msg: false,
            file_name: fileType === 4 ? attachment.name : undefined,
          };
          let uploaded: Json;
          try {
            uploaded = await api(`${path}/files`, {
              ...options,
              ...(attachment.data
                ? { file_data: Buffer.from(attachment.data).toString("base64") }
                : attachment.url
                  ? { url: attachment.url }
                  : {}),
            });
          } catch (error) {
            if (!attachment.url || attachment.data) throw error;
            uploaded = await api(`${path}/files`, {
              ...options,
              file_data: Buffer.from(
                await attachmentBytes(attachment, scope.signal),
              ).toString("base64"),
            });
          }
          if (!uploaded.file_info)
            throw new Error("QQ did not accept the attachment upload.");
          await api(`${path}/messages`, {
            msg_type: 7,
            media: { file_info: uploaded.file_info },
            msg_id: message.id,
            msg_seq: nextReplySequence(message.id),
          });
        } else if (attachment.kind === "image") {
          if (attachment.url)
            await api(`${path}/messages`, {
              image: attachment.url,
              msg_id: message.id,
            });
          else {
            const form = new FormData();
            form.set("msg_id", message.id);
            form.set(
              "file_image",
              blob(
                await attachmentBytes(attachment, scope.signal),
                attachment.mimeType,
              ),
              attachment.name,
            );
            await requestJson(`${base()}${path}/messages`, scope.signal, {
              method: "POST",
              headers: { Authorization: `QQBot ${await token()}` },
              body: form,
            });
          }
        } else if (attachment.url)
          await api(`${path}/messages`, {
            content: `[${attachment.name}: ${attachment.url}]`,
            msg_id: message.id,
          });
        else
          throw new Error(
            "QQ guild chats accept image uploads and attachment links. Send this file through a direct or group chat.",
          );
      }
    },
    async setup(request): Promise<ChannelSetupResult> {
      scope.signal.throwIfAborted();
      if (request.action === "begin") {
        setupSessions.clear();
        const key = randomBytes(32);
        const data = object(
          (
            await requestJson(
              "https://q.qq.com/lite/create_bind_task",
              scope.signal,
              jsonBody({ key: key.toString("base64") }),
            )
          ).data,
        );
        if (!data.task_id)
          throw new Error("QQ did not create a QR binding task.");
        const token = randomUUID();
        setupSessions.set(token, {
          taskId: String(data.task_id),
          key,
          expires: Date.now() + 480000,
        });
        return {
          status: "pending",
          token,
          qrUrl: `https://q.qq.com/qqbot/openclaw/connect.html?${new URLSearchParams({ task_id: String(data.task_id), source: "pal", _wv: "2" })}`,
        };
      }
      const session = setupSessions.get(request.token || "");
      if (request.action === "cancel") {
        setupSessions.delete(request.token || "");
        return { status: "cancelled" };
      }
      if (!session || Date.now() > session.expires) {
        setupSessions.delete(request.token || "");
        return { status: "expired" };
      }
      const result = object(
        (
          await requestJson(
            "https://q.qq.com/lite/poll_bind_result",
            scope.signal,
            jsonBody({ task_id: session.taskId }),
          )
        ).data,
      );
      if (Number(result.status) === 3) {
        setupSessions.delete(request.token!);
        return { status: "expired" };
      }
      if (Number(result.status) !== 2)
        return { status: "pending", token: request.token };
      if (!result.bot_appid || !result.bot_encrypt_secret)
        throw new Error(
          "QQ binding returned incomplete application credentials.",
        );
      const secret = decryptQqSecret(
        String(result.bot_encrypt_secret),
        session.key,
      );
      setupSessions.delete(request.token!);
      return {
        status: "success",
        fields: {
          app_id: String(result.bot_appid),
          secret,
          user_openid: String(result.user_openid || ""),
        },
      };
    },
  };
};
