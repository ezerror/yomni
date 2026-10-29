import { createHmac, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import type {
  ChannelAccount,
  ChannelAdapter,
  ChannelAdapterHost,
  ChannelAttachment,
  ChannelMessage,
  ChannelReply,
} from "../types.js";

// A2A envelope/signing adapted from MIT octop-gateway 1.0.0.
type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const string = (value: unknown): string => (value == null ? "" : String(value));
const PRIMARY = "wss://hag.cloud.huawei.com/openclaw/v1/ws/link";
const BACKUP = "wss://116.63.174.231/openclaw/v1/ws/link";
interface Link {
  name: string;
  url: string;
  socket?: WebSocket;
  heartbeat?: ReturnType<typeof setInterval>;
  retry?: ReturnType<typeof setTimeout>;
  attempts: number;
}

export function xiaoyiAuthHeaders(
  ak: string,
  sk: string,
  agentId: string,
  timestamp = Date.now().toString(),
): Record<string, string> {
  return {
    "x-access-key": ak,
    "x-sign": createHmac("sha256", sk).update(timestamp).digest("base64"),
    "x-ts": timestamp,
    "x-agent-id": agentId,
  };
}

export function xiaoyiArtifact(
  agentId: string,
  sessionId: string,
  taskId: string,
  messageId: string,
  parts: Json[],
  final = false,
): Json {
  return {
    msgType: "agent_response",
    agentId,
    sessionId,
    taskId,
    msgDetail: JSON.stringify({
      jsonrpc: "2.0",
      id: messageId,
      result: {
        taskId,
        kind: "artifact-update",
        append: true,
        lastChunk: true,
        final,
        artifact: {
          artifactId: `artifact_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
          parts,
        },
      },
    }),
  };
}

export function parseXiaoyiMessage(raw: Json): ChannelMessage | undefined {
  const params = object(raw.params);
  const session = string(params.sessionId || raw.sessionId);
  if (!session) return undefined;
  const request = object(params.message);
  const text: string[] = [];
  const attachments: ChannelAttachment[] = [];
  for (const value of Array.isArray(request.parts) ? request.parts : []) {
    const part = object(value);
    if (part.kind === "text" && part.text) text.push(string(part.text));
    if (part.kind !== "file") continue;
    const file = object(part.file);
    const mimeType = string(file.mimeType) || "application/octet-stream";
    const data = file.bytes
      ? Buffer.from(string(file.bytes), "base64")
      : undefined;
    if (!file.uri && !data) continue;
    attachments.push({
      name: string(file.name || "file"),
      mimeType,
      kind: mimeType.startsWith("image/")
        ? "image"
        : mimeType.startsWith("audio/")
          ? "audio"
          : mimeType.startsWith("video/")
            ? "video"
            : "file",
      url: string(file.uri) || undefined,
      data,
    });
  }
  return {
    id: string(raw.id || request.messageId || randomUUID()),
    conversationId: session,
    senderId: string(request.senderId || session),
    text: text.join(" "),
    group: false,
    mentioned: true,
    attachments,
    metadata: {
      session_id: session,
      task_id: string(params.id || raw.id),
      message_id: string(raw.id || request.messageId),
    },
  };
}

export function createXiaoyiAdapter(
  account: ChannelAccount,
  host: ChannelAdapterHost,
): ChannelAdapter {
  return new XiaoyiAdapter(account, host);
}

class XiaoyiAdapter implements ChannelAdapter {
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly links: Link[];
  private readonly routes = new Map<string, string>();
  private readonly seen = new Map<string, number>();
  private readonly sent = new Map<string, string>();
  private sendTimes: number[] = [];
  private sendQueue: Promise<void> = Promise.resolve();
  private readonly ak: string;
  private readonly sk: string;
  private readonly agentId: string;
  private active = false;
  private stopped = false;

  constructor(
    private readonly account: ChannelAccount,
    private readonly host: ChannelAdapterHost,
  ) {
    this.signal = AbortSignal.any([host.signal, this.controller.signal]);
    this.ak = string(account.fields.ak);
    this.sk = string(account.fields.sk);
    this.agentId = string(account.fields.agent_id);
    this.links = [
      {
        name: "primary",
        url: string(account.fields.ws_url || PRIMARY),
        attempts: 0,
      },
    ];
    const backup =
      account.fields.ws_url_backup === ""
        ? ""
        : string(account.fields.ws_url_backup || BACKUP);
    if (backup && backup !== this.links[0].url)
      this.links.push({ name: "backup", url: backup, attempts: 0 });
    this.signal.addEventListener(
      "abort",
      () => {
        void this.stop();
      },
      { once: true },
    );
  }

  private credentials(): void {
    if (!this.ak || !this.sk || !this.agentId)
      throw new Error("Enter the XiaoYi access key, secret key, and agent ID.");
  }

  async start(): Promise<void> {
    this.credentials();
    this.signal.throwIfAborted();
    if (this.active) return;
    this.stopped = false;
    this.active = true;
    this.host.status("connecting");
    const result = await Promise.allSettled(
      this.links.map((link) => this.connect(link, true)),
    );
    if (this.stopped || this.signal.aborted) return;
    if (result.every((value) => value.status === "rejected"))
      this.host.status("error", "connection_failed");
  }

  async probe(): Promise<void> {
    this.credentials();
    this.signal.throwIfAborted();
    const link: Link = { name: "probe", url: this.links[0].url, attempts: 0 };
    try {
      await this.connect(link, false);
    } finally {
      link.socket?.terminate();
    }
  }

  private async connect(link: Link, receive: boolean): Promise<void> {
    if (this.stopped || this.signal.aborted) return;
    const url = new URL(link.url);
    // Preserve TLS verification for the vendor's direct-IP backup endpoint.
    const servername =
      url.hostname === "116.63.174.231" ? "hag.cloud.huawei.com" : undefined;
    const options = {
      headers: xiaoyiAuthHeaders(this.ak, this.sk, this.agentId),
      handshakeTimeout: 30000,
      servername,
    };
    const socket = new WebSocket(link.url, options);
    link.socket = socket;
    socket.on("error", () => {});
    const abort = () => socket.terminate();
    this.signal.addEventListener("abort", abort, { once: true });
    socket.once("close", () => this.signal.removeEventListener("abort", abort));
    if (receive) {
      socket.on("message", (data) => {
        if (
          !this.active ||
          this.stopped ||
          this.signal.aborted ||
          link.socket !== socket
        )
          return;
        try {
          const parsed = object(JSON.parse(data.toString()));
          const envelope =
            parsed.msgDetail && !parsed.method
              ? { ...parsed, ...object(JSON.parse(string(parsed.msgDetail))) }
              : parsed;
          void this.incoming(envelope, link).catch(() => {
            if (!this.stopped) this.host.status("error", "message_failed");
          });
        } catch {
          this.host.status("error", "invalid_message");
        }
      });
      socket.on("close", () => {
        if (link.socket !== socket) return;
        link.socket = undefined;
        if (link.heartbeat) clearInterval(link.heartbeat);
        link.heartbeat = undefined;
        if (!this.active || this.stopped || this.signal.aborted) return;
        if (
          !this.links.some((item) => item.socket?.readyState === WebSocket.OPEN)
        )
          this.host.status("error", "connection_failed");
        this.retry(link);
      });
    }
    await new Promise<void>((resolve, reject) => {
      const fail = () => {
        socket.off("open", open);
        reject(
          new Error(
            "XiaoYi could not connect. Check the credentials and network.",
          ),
        );
      };
      const open = () => {
        socket.off("error", fail);
        socket.off("close", fail);
        if (this.stopped || this.signal.aborted) {
          socket.terminate();
          reject(new Error("XiaoYi connection cancelled."));
          return;
        }
        socket.send(
          JSON.stringify({
            msgType: "clawd_bot_init",
            agentId: this.agentId,
            msgDetail: JSON.stringify({
              agentId: this.agentId,
              hostname: hostname(),
            }),
          }),
        );
        link.attempts = 0;
        if (receive) {
          this.host.status("connected");
          link.heartbeat = setInterval(() => {
            if (this.stopped || socket.readyState !== WebSocket.OPEN) return;
            socket.send(
              JSON.stringify({
                msgType: "heartbeat",
                agentId: this.agentId,
                msgDetail: JSON.stringify({ timestamp: Date.now() }),
              }),
              (error) => {
                if (error) socket.terminate();
              },
            );
          }, 30000);
          link.heartbeat.unref?.();
        }
        resolve();
      };
      socket.once("open", open);
      socket.once("error", fail);
      socket.once("close", fail);
    });
  }

  private retry(link: Link): void {
    if (link.retry || link.attempts >= 50 || this.stopped) return;
    const delays = [1000, 2000, 5000, 10000, 30000, 60000];
    link.retry = setTimeout(
      () => {
        link.retry = undefined;
        if (!this.active || this.stopped || this.signal.aborted) return;
        void this.connect(link, true).catch(() => this.retry(link));
      },
      delays[Math.min(link.attempts++, delays.length - 1)],
    );
    link.retry.unref?.();
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.active = false;
    this.stopped = true;
    this.controller.abort();
    for (const link of this.links) {
      if (link.retry) clearTimeout(link.retry);
      if (link.heartbeat) clearInterval(link.heartbeat);
      link.retry = undefined;
      link.heartbeat = undefined;
      link.socket?.terminate();
      link.socket = undefined;
    }
    this.routes.clear();
    this.seen.clear();
    this.sent.clear();
  }

  private async incoming(raw: Json, link: Link): Promise<void> {
    if (
      this.stopped ||
      this.signal.aborted ||
      (raw.agentId && raw.agentId !== this.agentId)
    )
      return;
    const params = object(raw.params);
    const session = string(params.sessionId || raw.sessionId);
    if (session) this.routes.set(session, link.name);
    const control =
      raw.method === "clearContext" || raw.action === "clear"
        ? "reset"
        : raw.method === "tasks/cancel" || raw.action === "tasks/cancel"
          ? "cancel"
          : undefined;
    if (control && session) {
      if (!this.host.control)
        throw new Error(
          "The conversation service does not support this action.",
        );
      const id = string(raw.id || randomUUID());
      const message: ChannelMessage = {
        id,
        conversationId: session,
        senderId: session,
        text: "",
        group: false,
        mentioned: true,
        metadata: { session_id: session, task_id: string(params.id || id) },
      };
      await this.host.control(message, control);
      if (this.stopped || this.signal.aborted) return;
      if (control === "reset") this.sent.clear();
      await this.sendEnvelope(session, {
        msgType: "agent_response",
        agentId: this.agentId,
        sessionId: session,
        taskId: id,
        msgDetail: JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            ...(control === "cancel" ? { id } : {}),
            status: { state: control === "reset" ? "cleared" : "canceled" },
          },
        }),
      });
      return;
    }
    if (raw.method !== "message/stream") return;
    const message = parseXiaoyiMessage(raw);
    if (!message || (!message.text && !message.attachments?.length)) return;
    for (const [key, timestamp] of this.seen)
      if (timestamp < Date.now() - 300000) this.seen.delete(key);
    if (this.seen.has(message.id)) return;
    this.seen.set(message.id, Date.now());
    while (this.seen.size > 1000)
      this.seen.delete(this.seen.keys().next().value!);
    if (!this.stopped && !this.signal.aborted) await this.host.receive(message);
  }

  private async sendEnvelope(session: string, payload: Json): Promise<void> {
    if (this.stopped || this.signal.aborted)
      throw new Error("XiaoYi connection is closed.");
    const slot = this.sendQueue
      .catch(() => {})
      .then(async () => {
        this.sendTimes = this.sendTimes.filter(
          (time) => time > Date.now() - 60000,
        );
        if (this.sendTimes.length >= 20)
          await delay(
            Math.max(0, this.sendTimes[0] + 60000 - Date.now()),
            undefined,
            { signal: this.signal },
          );
        this.signal.throwIfAborted();
        if (this.stopped) throw new Error("XiaoYi connection is closed.");
        this.sendTimes.push(Date.now());
      });
    this.sendQueue = slot;
    await slot;
    const preferred = this.routes.get(session);
    const candidates = [...this.links].sort(
      (a, b) => Number(b.name === preferred) - Number(a.name === preferred),
    );
    const socket = candidates.find(
      (item) => item.socket?.readyState === WebSocket.OPEN,
    )?.socket;
    if (!socket)
      throw new Error("XiaoYi is reconnecting. Try again when connected.");
    await new Promise<void>((resolve, reject) =>
      socket.send(JSON.stringify(payload), (error) =>
        error
          ? reject(new Error("XiaoYi could not send the reply. Try again."))
          : resolve(),
      ),
    );
  }

  async send(message: ChannelMessage, reply: ChannelReply): Promise<void> {
    const session = string(
      message.metadata?.session_id || message.conversationId,
    );
    const task = string(message.metadata?.task_id || message.id);
    const id = string(message.metadata?.message_id || message.id);
    const key = `${session}:${reply.key || message.id}`;
    const previous = this.sent.get(key) || "";
    const text = reply.text.startsWith(previous)
      ? reply.text.slice(previous.length)
      : reply.text;
    // Core sends cumulative text; A2A artifact append needs only its new suffix.
    for (let pos = 0; pos < text.length; pos += 4000)
      await this.sendEnvelope(
        session,
        xiaoyiArtifact(this.agentId, session, task, id, [
          { kind: "text", text: text.slice(pos, pos + 4000) },
        ]),
      );
    this.sent.set(key, reply.text);
    if (!reply.final) return;
    try {
      for (const attachment of reply.attachments || []) {
        const file: Json = {
          name: attachment.name,
          mimeType: attachment.mimeType || "application/octet-stream",
        };
        if (attachment.url) file.uri = attachment.url;
        else if (attachment.data)
          file.bytes = Buffer.from(attachment.data).toString("base64");
        else throw new Error("XiaoYi attachment has no content.");
        await this.sendEnvelope(
          session,
          xiaoyiArtifact(this.agentId, session, task, id, [
            { kind: "file", file },
          ]),
        );
      }
      await this.sendEnvelope(session, {
        msgType: "agent_response",
        agentId: this.agentId,
        sessionId: session,
        taskId: task,
        msgDetail: JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            taskId: task,
            kind: "status-update",
            final: false,
            status: {
              message: { role: "agent", parts: [{ kind: "text", text: "" }] },
              state: "completed",
            },
          },
        }),
      });
      await this.sendEnvelope(
        session,
        xiaoyiArtifact(
          this.agentId,
          session,
          task,
          id,
          [{ kind: "text", text: "" }],
          true,
        ),
      );
    } finally {
      this.sent.delete(key);
    }
  }
}
