// Adapted from octop-gateway 1.0.0 group_context.py (MIT).
import { downloadBytes } from "./adapters/enterprise-common";
import type {
  ChannelAccount,
  ChannelAttachment,
  ChannelMessage,
} from "./types";

type Entry = {
  id: string;
  sender: string;
  text: string;
  attachments: ChannelAttachment[];
  at: number;
};
export function groupPolicy(
  account: ChannelAccount,
  message: ChannelMessage,
): Record<string, unknown> {
  const configured = account.fields.group_context;
  const policy =
    configured && typeof configured === "object"
      ? (configured as Record<string, unknown>)
      : {};
  const overrides =
    policy.groups && typeof policy.groups === "object"
      ? (policy.groups as Record<string, Record<string, unknown>>)[
          message.conversationId
        ]
      : {};
  return {
    enabled: true,
    visibility: "auto",
    activation: "mention",
    history: "recent",
    history_limit: 10,
    history_ttl_seconds: 300,
    clear_after_reply: true,
    ...(account.kind !== "qq" && account.fields.group_activation === "always"
      ? { visibility: "all", activation: "always" }
      : {}),
    ...policy,
    ...overrides,
  };
}
export function groupActivates(
  account: ChannelAccount,
  message: ChannelMessage,
): boolean {
  const p = groupPolicy(account, message);
  return (
    message.mentioned ||
    (p.enabled === true && p.visibility === "all" && p.activation === "always")
  );
}
async function hydrate(
  attachments: ChannelAttachment[],
  signal: AbortSignal,
): Promise<ChannelAttachment[]> {
  return Promise.all(
    attachments.map(async (item) => ({
      ...item,
      ...(item.data
        ? { data: new Uint8Array(item.data) }
        : item.url
          ? { data: await downloadBytes(item.url, signal) }
          : {}),
    })),
  );
}
export class GroupContextBuffer {
  private history = new Map<string, Entry[]>();
  private pending = new Map<string, Promise<unknown>>();
  private versions = new Map<string, number>();
  delete(key: string): boolean {
    this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
    this.pending.delete(key);
    return this.history.delete(key);
  }
  replied(key: string, account: ChannelAccount, message: ChannelMessage): void {
    if (groupPolicy(account, message).clear_after_reply !== false)
      this.history.delete(key);
  }
  prepare(
    key: string,
    account: ChannelAccount,
    message: ChannelMessage,
    signal: AbortSignal,
    locale: string,
  ): Promise<ChannelMessage | undefined> {
    const version = this.versions.get(key) ?? 0;
    const task = (this.pending.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.apply(key, account, message, signal, locale, version));
    this.pending.set(key, task);
    void task
      .finally(() => {
        if (this.pending.get(key) === task) this.pending.delete(key);
      })
      .catch(() => {});
    return task;
  }
  private async apply(
    key: string,
    account: ChannelAccount,
    message: ChannelMessage,
    signal: AbortSignal,
    locale: string,
    version: number,
  ): Promise<ChannelMessage | undefined> {
    signal.throwIfAborted();
    if ((this.versions.get(key) ?? 0) !== version) return undefined;
    const p = groupPolicy(account, message),
      activate = groupActivates(account, message);
    const limit = Math.max(0, Math.min(50, Number(p.history_limit) || 0));
    const retain =
      p.enabled !== false &&
      p.visibility !== "mention_only" &&
      p.history !== "none" &&
      limit > 0;
    if (!retain) return activate ? message : undefined;
    const now = Date.now(),
      ttl = Math.max(0, Number(p.history_ttl_seconds)) * 1000;
    const previousHistory = this.history.get(key);
    const local = (previousHistory ?? []).filter(
      (item) => !ttl || now - item.at < ttl,
    );
    const supplied = Array.isArray(message.metadata?.group_context)
      ? (message.metadata.group_context as ChannelMessage[])
      : [];
    const entries = new Map<string, Entry>();
    for (const item of local) entries.set(item.id, item);
    for (const item of supplied.slice(-limit)) {
      if (
        !item ||
        item.id === message.id ||
        item.conversationId !== message.conversationId
      )
        continue;
      entries.set(item.id, {
        id: item.id,
        sender:
          item.senderName || (locale.startsWith("zh") ? "群成员" : "Member"),
        text: item.text || "",
        attachments: await hydrate(item.attachments ?? [], signal),
        at: now,
      });
    }
    let context = [...entries.values()].slice(-limit);
    // Cache bytes now, while platform URLs/tokens are still valid. A file-only
    // passive message is meaningful group history even without a text field.
    const current = {
      id: message.id,
      sender:
        message.senderName || (locale.startsWith("zh") ? "群成员" : "Member"),
      text: message.text,
      attachments: await hydrate(message.attachments ?? [], signal),
      at: now,
    };
    signal.throwIfAborted();
    if ((this.versions.get(key) ?? 0) !== version) return undefined;
    // A completed reply clears older context without cancelling an accepted
    // next message whose attachments are still downloading. Reset is the
    // separate version boundary that intentionally invalidates pending work.
    if (this.history.get(key) !== previousHistory) context = [];
    this.history.set(
      key,
      [...context, current]
        .filter((item) => item.text || item.attachments.length)
        .slice(-limit),
    );
    if (!activate) return undefined;
    const lines = context
      .filter((item) => item.text)
      .map((item) => `${item.sender}: ${item.text}`);
    return {
      ...message,
      text: lines.length
        ? `${locale.startsWith("zh") ? "近期群聊消息：" : "Recent group messages:"}\n${lines.join("\n")}\n\n${message.text}`
        : message.text,
      attachments: [
        ...context.flatMap((item) => item.attachments),
        ...current.attachments,
      ],
    };
  }
}
