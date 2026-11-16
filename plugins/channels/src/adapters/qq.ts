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
import { stableMarkdownPrefix, stripThinkTags } from "./qq-markdown";
import { QqStreamSession } from "./qq-stream";
export {
  stableMarkdownPrefix,
  stripThinkTags,
  extractThinkBlocks,
  reconcileStreamText,
} from "./qq-markdown";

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
  const botMentions = [
    botId,
    ...(data.mentions ?? [])
      .filter((value: Json) => value.is_you)
      .map((value: Json) => String(value.id)),
  ];
  let strippedBot = false;
  for (const id of botMentions)
    if (id) {
      const mention = new RegExp(
        `<@!?${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}>\\s*`,
        "g",
      );
      if (text.match(mention)) strippedBot = true;
      text = text.replace(mention, " ").trim();
    }
  // AT gateway events already identify the bot, whose user mention ID may
  // differ from its application ID. Preserve every other user mention.
  if (
    !strippedBot &&
    (type === "AT_MESSAGE_CREATE" || type === "GROUP_AT_MESSAGE_CREATE")
  )
    text = text.replace(/^\s*<@!?[\w-]+>\s*/, "");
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
          : mime.startsWith("audio/") || mime === "voice" || value.voice_wav_url
            ? "audio"
            : "file",
    });
  }
  const recent: ChannelMessage[] = [];
  const scene = new Map<string, string>(
    (data.message_scene?.ext ?? []).map((item: string) => {
      const at = item.indexOf("=");
      return [item.slice(0, at), item.slice(at + 1)];
    }),
  );
  for (const element of Array.isArray(data.msg_elements)
    ? data.msg_elements
    : []) {
    if (!element.msg_idx || element.msg_idx === scene.get("msg_idx")) continue;
    const parsed = parseQqMessage(
      type,
      {
        id: element.msg_idx,
        content: element.content,
        attachments: element.attachments,
        author: element.author || author,
        group_openid: data.group_openid,
        group_id: data.group_id,
        channel_id: data.channel_id,
        guild_id: data.guild_id,
      },
      botId,
    );
    if (!parsed) continue;
    if (element.msg_idx === scene.get("ref_msg_idx")) {
      if (parsed.text)
        text += `${text ? "\n" : ""}[quoted message: ${parsed.text}]`;
      attachments.push(...(parsed.attachments ?? []));
    } else recent.push(parsed);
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
    metadata: {
      kind,
      destination,
      guildId: data.guild_id,
      ...(recent.length ? { group_context: recent } : {}),
    },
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
    {
      session: QqStreamSession;
      timer?: ReturnType<typeof setInterval>;
      unsubscribe?: () => void;
    }
  >();
  const markdownUnsupported = new Set<string>();
  const replySequences = new Map<string, number>();
  const nextReplySequence = (id: string) => {
    const next = ((replySequences.get(id) || 0) + 1) % 65536;
    replySequences.delete(id);
    replySequences.set(id, next);
    if (replySequences.size > 1000)
      replySequences.delete(replySequences.keys().next().value!);
    return next;
  };
  const endpoint = (message: ChannelMessage) => {
    const kind = message.metadata?.kind || message.metadata?.msg_type || "c2c";
    const destination = encodeURIComponent(
      String(
        message.metadata?.destination ||
          message.metadata?.group_openid ||
          message.metadata?.user_openid ||
          message.conversationId.replace(/^(c2c|group|direct|channel):/, ""),
      ),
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
  const openStream = (message: ChannelMessage, key: string) => {
    let state = streams.get(key) || streams.get(message.id);
    if (state) {
      streams.set(key, state);
      return state;
    }
    const session = new QqStreamSession(
      async (frame) => {
        const result = await api(`${endpoint(message)}/stream_messages`, {
          input_mode: "replace",
          input_state: frame.state,
          content_type: "markdown",
          content_raw:
            frame.state === 10 && !frame.text.endsWith("\n")
              ? `${frame.text}\n`
              : frame.text,
          event_id: message.id,
          msg_id: message.id,
          msg_seq: frame.sequence,
          index: frame.index,
          stream_msg_id: frame.streamId,
        });
        return String(result.id || result.stream_msg_id || "") || undefined;
      },
      scope.signal,
      Math.max(0, Number(account.fields.stream_throttle_ms ?? 150)),
    );
    state = { session };
    streams.set(key, state);
    streams.set(message.id, state);
    session.offer("\n");
    const interval = Number(account.fields.stream_hold_keepalive_s ?? 3) * 1000;
    if (interval > 0) {
      state.timer = setInterval(
        () => session.offer(session.accepted || "\n"),
        interval,
      );
      state.timer.unref?.();
    }
    return state;
  };
  const retireStream = (
    state: NonNullable<ReturnType<typeof streams.get>>,
    cancel = false,
  ) => {
    if (state.timer) clearInterval(state.timer);
    state.unsubscribe?.();
    if (cancel) state.session.cancel();
    for (const [key, candidate] of streams)
      if (candidate === state) streams.delete(key);
  };
  const sendStatic = async (message: ChannelMessage, text: string) => {
    const path = endpoint(message);
    const rich = path.startsWith("/v2/");
    for (const content of splitText(text, 4000)) {
      const reference = message.id
        ? { msg_id: message.id, msg_seq: nextReplySequence(message.id) }
        : {};
      if (rich && !markdownUnsupported.has(path)) {
        try {
          await api(`${path}/messages`, {
            content: "",
            markdown: { content },
            msg_type: 2,
            ...reference,
          });
          continue;
        } catch {
          markdownUnsupported.add(path);
        }
      }
      await api(`${path}/messages`, { content, msg_type: 0, ...reference });
    }
  };
  return {
    async beginReply(message, signal = scope.signal) {
      if (
        message.metadata?.kind === "c2c" &&
        account.responseMode === "stream"
      ) {
        const state = openStream(message, message.id);
        state.unsubscribe?.();
        const abort = () => retireStream(state, true);
        signal.addEventListener("abort", abort, { once: true });
        state.unsubscribe = () => signal.removeEventListener("abort", abort);
        if (signal.aborted) abort();
      }
    },
    async start() {
      await gatewayUrl();
      gateway.start();
    },
    async stop() {
      scope.stop();
      setupSessions.clear();
      for (const state of streams.values()) retireStream(state, true);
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
      const text = stripThinkTags(reply.text);
      if (stream) {
        const state = openStream(message, key);
        if (reply.reset) state.session.reset();
        if (reply.final) {
          if (state.timer) clearInterval(state.timer);
          await state.session.finish(`\n${text}`);
          if (state.session.failed && text) await sendStatic(message, text);
          retireStream(state);
        } else {
          const prefix = stableMarkdownPrefix(text);
          if (prefix) state.session.offer(`\n${prefix}`);
        }
      } else if (reply.final && text) await sendStatic(message, text);
      if (!reply.final) return;
      streams.delete(key);
      streams.delete(message.id);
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
          await sendStatic(
            message,
            `[File: ${attachment.name} (local file: send through a direct or group chat)]`,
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
          qrUrl: `https://q.qq.com/qqbot/openclaw/connect.html?${new URLSearchParams({ task_id: String(data.task_id), source: "yomni", _wv: "2" })}`,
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
