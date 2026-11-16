import { randomUUID } from "node:crypto";
import WebSocket from "ws";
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
  pause,
  requestJson,
  required,
  splitText,
  splitUtf8,
  type Json,
} from "./enterprise-common";

const ROBOT_TOPIC = "/v1.0/im/bot/messages/get";
export function parseDingtalkMessage(data: Json): ChannelMessage | undefined {
  const senderId = String(data.senderStaffId || data.senderId || "");
  if (!data.msgId || !senderId || !data.conversationId) return;
  const group = String(data.conversationType) !== "1";
  const content = object(data.content);
  const attachments: ChannelAttachment[] = [];
  const texts: string[] = [];
  if (data.text?.content)
    texts.push(String(data.text.content).replace(/^@[^\s]{1,30}\s+/, ""));
  const part = (value: Json, type: string) => {
    if (value.text) texts.push(String(value.text));
    const code = value.downloadCode || value.pictureDownloadCode || value.url;
    if (code)
      attachments.push({
        name: String(
          value.fileName || (type === "picture" ? "image.png" : "attachment"),
        ),
        url: /^https?:\/\//i.test(String(code))
          ? String(code)
          : `dingtalk-download:${code}`,
        kind:
          type === "picture" || type === "image"
            ? "image"
            : type === "audio"
              ? "audio"
              : type === "video"
                ? "video"
                : "file",
      });
  };
  if (data.msgtype === "richText")
    for (const item of content.richText ?? [])
      part(object(item), String(item.type));
  else part(content, String(data.msgtype));
  if (!texts.length && !attachments.length) return;
  return {
    id: String(data.msgId),
    conversationId: String(data.conversationId),
    senderId,
    senderName: String(data.senderNick || ""),
    text: texts.join("\n"),
    group,
    mentioned:
      !group || data.isInAtList === true || data.isInAtList === undefined,
    attachments,
    metadata: {
      webhook: data.sessionWebhook,
      webhookExpires: data.sessionWebhookExpiredTime,
      robotCode: data.robotCode,
    },
  };
}
export function dingtalkAck(
  frame: Json,
  response: unknown = { errcode: 0, errmsg: "ok" },
): Json {
  return {
    code: 200,
    headers: {
      contentType: "application/json",
      messageId: frame.headers?.messageId,
    },
    message: "OK",
    data: JSON.stringify({ response }),
  };
}
export const createDingtalkAdapter: ChannelAdapterFactory = (account, host) => {
  const scope = adapterScope(host);
  const appKey = () => required(account, "client_id", "app_key");
  const appSecret = () => required(account, "client_secret", "app_secret");
  const robotCode = () => field(account, "robot_code") || appKey();
  let accessToken = "";
  let expires = 0;
  let tokenTask: Promise<string> | undefined;
  let socket: WebSocket | undefined;
  let task: Promise<void> | undefined;
  const sessions = new Map<string, { deviceCode: string; expires: number }>();
  const token = async (): Promise<string> => {
    if (accessToken && Date.now() < expires) return accessToken;
    tokenTask ??= (async () => {
      const data = await requestJson(
        "https://api.dingtalk.com/v1.0/oauth2/accessToken",
        scope.signal,
        jsonBody({ appKey: appKey(), appSecret: appSecret() }),
      );
      if (!data.accessToken)
        throw new Error(
          "DingTalk did not provide an access token. Check the application credentials.",
        );
      accessToken = String(data.accessToken);
      expires =
        Date.now() +
        Math.max(1000, (Number(data.expireIn || 7200) - 300) * 1000);
      return accessToken;
    })().finally(() => {
      tokenTask = undefined;
    });
    return tokenTask;
  };
  const api = async (path: string, value: unknown) =>
    requestJson(`https://api.dingtalk.com/v1.0${path}`, scope.signal, {
      ...jsonBody(value),
      headers: {
        "Content-Type": "application/json",
        "x-acs-dingtalk-access-token": await token(),
      },
    });
  const endpoint = async () => {
    const result = await requestJson(
      "https://api.dingtalk.com/v1.0/gateway/connections/open",
      scope.signal,
      {
        ...jsonBody({
          clientId: appKey(),
          clientSecret: appSecret(),
          ua: "yomni",
          subscriptions: [{ type: "CALLBACK", topic: ROBOT_TOPIC }],
        }),
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      },
    );
    if (!result.endpoint || !result.ticket)
      throw new Error("Enable DingTalk Stream mode and reconnect.");
    const url = new URL(String(result.endpoint));
    url.searchParams.set("ticket", String(result.ticket));
    return url.toString();
  };
  const receive = async (data: Json) => {
    const message = parseDingtalkMessage(data);
    if (!message || scope.signal.aborted) return;
    for (const attachment of message.attachments ?? []) {
      let url = attachment.url!;
      if (url.startsWith("dingtalk-download:")) {
        const resolved = await api("/robot/messageFiles/download", {
          downloadCode: url.slice("dingtalk-download:".length),
          robotCode: robotCode(),
        });
        if (!resolved.downloadUrl)
          throw new Error(
            "DingTalk did not provide the attachment download URL.",
          );
        url = String(resolved.downloadUrl);
      }
      attachment.data = await downloadBytes(url, scope.signal);
      delete attachment.url;
    }
    if (!scope.signal.aborted) await host.receive(message);
  };
  const connect = async (url: string, probe = false) =>
    new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, { handshakeTimeout: 20000 });
      if (!probe) socket = ws;
      let opened = false;
      const abort = () => ws.terminate();
      scope.signal.addEventListener("abort", abort, { once: true });
      ws.on("error", reject);
      ws.on("open", () => {
        opened = true;
        if (probe) {
          ws.close();
          resolve();
        } else if (!scope.signal.aborted) host.status("connected");
      });
      ws.on("message", (raw) => {
        if (scope.signal.aborted || probe) return;
        try {
          const frame = object(JSON.parse(raw.toString()));
          if (frame.type === "SYSTEM") {
            if (["ping", "disconnect"].includes(frame.headers?.topic)) {
              ws.send(
                JSON.stringify({
                  code: 200,
                  headers: frame.headers,
                  message: "OK",
                  data: frame.data,
                }),
                () => {
                  if (frame.headers?.topic === "disconnect") ws.close();
                },
              );
            }
          } else if (
            frame.type === "CALLBACK" &&
            frame.headers?.topic === ROBOT_TOPIC
          ) {
            void receive(object(JSON.parse(String(frame.data))))
              .then(() => {
                if (!scope.signal.aborted && ws.readyState === WebSocket.OPEN)
                  ws.send(JSON.stringify(dingtalkAck(frame)));
              })
              .catch(scope.report);
          }
        } catch (error) {
          scope.report(error);
        }
      });
      ws.on("close", () => {
        scope.signal.removeEventListener("abort", abort);
        if (socket === ws) socket = undefined;
        if (!opened && !scope.signal.aborted)
          reject(
            new Error("DingTalk closed the connection before authentication."),
          );
        else resolve();
      });
      if (scope.signal.aborted) abort();
    });
  const sendOpenApi = async (
    message: ChannelMessage,
    msgKey: string,
    params: Json,
  ) => {
    const result = await api(
      message.group
        ? "/robot/groupMessages/send"
        : "/robot/oToMessages/batchSend",
      {
        robotCode: robotCode(),
        ...(message.group
          ? { openConversationId: message.conversationId }
          : { userIds: [message.senderId] }),
        msgKey,
        msgParam: JSON.stringify(params),
      },
    );
    if (!result.processQueryKey && !result.requestId)
      throw new Error("DingTalk did not confirm this message was sent.");
  };
  return {
    async probe() {
      await token();
      await connect(await endpoint(), true);
    },
    async start() {
      if (task) return;
      await token();
      const first = await endpoint();
      task = (async () => {
        let url = first;
        let delay = 1000;
        while (!scope.signal.aborted) {
          try {
            await connect(url);
          } catch (error) {
            if (!scope.signal.aborted) scope.report(error);
          }
          if (scope.signal.aborted) return;
          host.status("connecting");
          await pause(delay, scope.signal);
          delay = Math.min(30000, delay * 2);
          try {
            url = await endpoint();
          } catch (error) {
            scope.report(error);
          }
        }
      })().catch(scope.report);
    },
    async stop() {
      scope.stop();
      socket?.terminate();
      await task;
      sessions.clear();
    },
    async send(message, reply) {
      // DingTalk session webhooks cannot edit earlier messages; send the final accumulated reply.
      if (!reply.final) return;
      scope.signal.throwIfAborted();
      const webhook = String(message.metadata?.webhook || "");
      const expires = Number(message.metadata?.webhookExpires || 0);
      if (webhook && (!expires || Date.now() < expires)) {
        for (const text of splitUtf8(reply.text, 18000))
          await requestJson(
            webhook,
            scope.signal,
            jsonBody(
              reply.text.length <= 3500
                ? { msgtype: "markdown", markdown: { title: "Yomni", text } }
                : { msgtype: "text", text: { content: text } },
            ),
          );
      } else
        for (const text of splitText(reply.text, 3500))
          await sendOpenApi(message, "sampleMarkdown", { title: "Yomni", text });
      for (const attachment of reply.attachments ?? []) {
        const kind =
          attachment.kind === "image"
            ? "image"
            : attachment.kind === "audio"
              ? "voice"
              : "file";
        const form = new FormData();
        form.set("type", kind);
        form.set(
          "media",
          blob(
            await attachmentBytes(attachment, scope.signal),
            attachment.mimeType,
          ),
          attachment.name,
        );
        const uploaded = await requestJson(
          `https://oapi.dingtalk.com/media/upload?${new URLSearchParams({ access_token: await token(), type: kind })}`,
          scope.signal,
          { method: "POST", body: form },
        );
        if (!uploaded.media_id)
          throw new Error("DingTalk did not accept the attachment upload.");
        const params =
          kind === "image"
            ? { photoURL: uploaded.media_id }
            : kind === "voice"
              ? { mediaId: uploaded.media_id }
              : {
                  mediaId: uploaded.media_id,
                  fileName: attachment.name,
                  fileType: attachment.name.split(".").at(-1) || "file",
                };
        await sendOpenApi(
          message,
          kind === "image"
            ? "sampleImageMsg"
            : kind === "voice"
              ? "sampleAudio"
              : "sampleFile",
          params,
        );
      }
    },
    async setup(request) {
      const registration = (path: string, value: unknown) =>
        requestJson(
          `https://oapi.dingtalk.com/app/registration/${path}`,
          scope.signal,
          jsonBody(value),
        );
      if (request.action === "begin") {
        sessions.clear();
        const init = await registration("init", {});
        if (!init.nonce)
          throw new Error("DingTalk registration did not return a nonce.");
        const data = await registration("begin", { nonce: init.nonce });
        if (
          !data.device_code ||
          !data.user_code ||
          !data.verification_uri_complete
        )
          throw new Error(
            "DingTalk registration returned incomplete setup information.",
          );
        const token = randomUUID();
        sessions.set(token, {
          deviceCode: String(data.device_code),
          expires: Date.now() + Number(data.expires_in || 600) * 1000,
        });
        return {
          status: "pending",
          token,
          qrUrl: String(data.verification_uri_complete),
          verificationUrl: String(data.verification_uri_complete),
          userCode: String(data.user_code),
        };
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
      const data = await registration("poll", {
        device_code: session.deviceCode,
      });
      const status = String(data.status).toUpperCase();
      if (status === "WAITING")
        return { status: "pending", token: request.token };
      if (status === "EXPIRED") {
        sessions.delete(request.token!);
        return { status: "expired" };
      }
      if (status === "FAIL") {
        sessions.delete(request.token!);
        throw new Error(
          "DingTalk authorization was declined. Start the setup again.",
        );
      }
      if (status !== "SUCCESS" || !data.client_id || !data.client_secret)
        throw new Error(
          "DingTalk returned incomplete registration credentials.",
        );
      sessions.delete(request.token!);
      return {
        status: "success",
        fields: {
          client_id: String(data.client_id),
          client_secret: String(data.client_secret),
        },
      };
    },
  };
};
