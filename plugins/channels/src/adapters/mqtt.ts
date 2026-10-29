import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { connect, type IClientOptions, type MqttClient } from "mqtt";
import type { ChannelAdapterFactory, ChannelMessage } from "../types";
import { adapterScope, field, object, required } from "./enterprise-common";

export function parseMqttMessage(
  topic: string,
  payload: string,
  messageId?: string,
): ChannelMessage | undefined {
  let data: Record<string, any> = {};
  try {
    data = object(JSON.parse(payload));
  } catch {
    data.text = payload;
  }
  const text = String(data.text || "").trim();
  if (!text) return;
  const clientId = String(
    data.redirect_client_id || topic.split("/")[1] || "unknown-client",
  );
  return {
    id: String(data.id || messageId || randomUUID()),
    conversationId: clientId,
    senderId: clientId,
    text,
    group: false,
    mentioned: true,
    metadata: { topic, clientId },
  };
}

export const createMqttAdapter: ChannelAdapterFactory = (account, host) => {
  const scope = adapterScope(host);
  let client: MqttClient | undefined;
  const qos = (): 0 | 1 | 2 => {
    const value = Number(account.fields.qos ?? 2);
    if (![0, 1, 2].includes(value))
      throw new Error("MQTT QoS must be 0, 1 or 2.");
    return value as 0 | 1 | 2;
  };
  const connection = async (probe: boolean) => {
    const hostname = required(account, "host");
    const username = field(account, "username");
    const password =
      typeof account.fields.password === "string"
        ? account.fields.password
        : undefined;
    // MQTT 3.1.1 requires the User Name flag when the Password flag is set.
    if (password && !username)
      throw new Error("Enter a broker username when using a password.");
    const transport = field(account, "transport") || "tcp";
    const tls =
      account.fields.tls_enabled !== undefined
        ? account.fields.tls_enabled !== false
        : !["mqtt", "ws"].includes(transport);
    const protocol = ["mqtt", "mqtts", "ws", "wss"].includes(transport)
      ? transport
      : transport === "websockets"
        ? tls
          ? "wss"
          : "ws"
        : tls
          ? "mqtts"
          : "mqtt";
    const options: IClientOptions = {
      clientId: `pal-${account.id.slice(0, 20)}-${randomUUID().slice(0, 8)}`,
      clean: account.fields.clean_session !== false,
      protocolVersion: 4,
      keepalive: 60,
      connectTimeout: 15000,
      reconnectPeriod: probe ? 0 : 1000,
      username: username || undefined,
      password,
      manualConnect: true,
      timerVariant: "native",
    };
    if (tls) {
      if (field(account, "tls_ca_pem"))
        options.ca = field(account, "tls_ca_pem");
      else if (field(account, "tls_ca_certs"))
        options.ca = await readFile(field(account, "tls_ca_certs"));
      if (field(account, "tls_certfile"))
        options.cert = await readFile(field(account, "tls_certfile"));
      if (field(account, "tls_keyfile"))
        options.key = await readFile(field(account, "tls_keyfile"));
    }
    const url = new URL(
      hostname.includes("://") ? hostname : `${protocol}://${hostname}`,
    );
    if (!url.port)
      url.port = String(
        account.fields.port ||
          (protocol === "wss"
            ? 443
            : protocol === "ws"
              ? 80
              : tls
                ? 8883
                : 1883),
      );
    const value = connect(url.toString(), options);
    const abort = () => {
      void value.endAsync(true).catch(() => {});
    };
    scope.signal.addEventListener("abort", abort, { once: true });
    value.once("end", () => scope.signal.removeEventListener("abort", abort));
    const connected = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => finish(new Error("MQTT connection timed out.")),
        16000,
      );
      const finish = (error?: Error) => {
        clearTimeout(timeout);
        value.off("connect", ready);
        value.off("error", fail);
        scope.signal.removeEventListener("abort", aborted);
        error ? reject(error) : resolve();
      };
      const ready = () => finish();
      const fail = (error: Error) => finish(error);
      const aborted = () => finish(new Error("MQTT connection cancelled."));
      value.once("connect", ready);
      value.once("error", fail);
      scope.signal.addEventListener("abort", aborted, { once: true });
      // Attach listeners before MQTT.js serializes CONNECT or opens the stream.
      try {
        scope.signal.throwIfAborted();
        value.connect();
      } catch (error) {
        finish(
          error instanceof Error ? error : new Error("MQTT connection failed."),
        );
      }
    });
    try {
      await connected;
      scope.signal.throwIfAborted();
    } catch (error) {
      await value.endAsync(true);
      throw error;
    }
    return value;
  };
  return {
    async probe() {
      const value = await connection(true);
      await value.endAsync();
    },
    async start() {
      const subscription = field(account, "subscribe_topic") || "devices/+/in";
      client = await connection(false);
      const current = client;
      current.on("error", scope.report);
      current.on("offline", () => {
        if (!scope.signal.aborted) host.status("connecting");
      });
      current.on("connect", () => {
        if (!scope.signal.aborted) host.status("connected");
      });
      current.on("message", (topic, payload, packet) => {
        if (scope.signal.aborted) return;
        const message = parseMqttMessage(
          topic,
          payload.toString(),
          packet.dup ? `${topic}:${packet.messageId}` : undefined,
        );
        if (message) void host.receive(message).catch(scope.report);
      });
      const grants = await current.subscribeAsync(subscription, { qos: qos() });
      if (grants.some((grant) => Number(grant.qos) === 128))
        throw new Error("The MQTT broker rejected the subscription.");
      host.status("connected");
    },
    async stop() {
      scope.stop();
      const current = client;
      client = undefined;
      await current?.endAsync(true);
    },
    async send(message, reply) {
      if (!reply.final) return;
      scope.signal.throwIfAborted();
      if (!client?.connected)
        throw new Error("Reconnect the MQTT account before sending.");
      const topic = (
        field(account, "publish_topic") || "devices/{client_id}/out"
      ).replaceAll(
        "{client_id}",
        String(message.metadata?.clientId || message.conversationId),
      );
      const text = [
        reply.text,
        ...(reply.attachments ?? []).map((attachment) => {
          if (!attachment.url)
            throw new Error(
              "MQTT can deliver attachment URLs only. Save or share this file through another channel.",
            );
          return `[${attachment.name}: ${attachment.url}]`;
        }),
      ]
        .filter(Boolean)
        .join("\n");
      if (text) await client.publishAsync(topic, text, { qos: qos() });
    },
  };
};
