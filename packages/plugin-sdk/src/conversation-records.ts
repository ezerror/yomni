import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import { sliceToolOutputPage, toolOutputPreview, type ToolOutputPage } from "@yomni/contracts";
import type { ChatMessage } from "@yomni/contracts";
import type {
  ConversationRecordChange,
  ConversationRecordCommit,
  ConversationRecordCommitResult,
  ConversationRecordCreate,
  ConversationRecordEventPage,
  ConversationRecordEventsQuery,
  ConversationRecordQuery,
  ConversationRecordReceipt,
  ConversationRecordRemove,
  ConversationRecordSnapshot,
  ConversationRecordSummary,
  ConversationRecordTarget,
  ConversationRecordHistoryBase,
  ConversationRecordMessage,
  ConversationRecordJson,
} from "@yomni/contracts/conversation-records";

export function recordMessages(messages: readonly ChatMessage[]): readonly ConversationRecordMessage[] {
  return messages.map(({ id, role, content, createdAt, ...native }) => ({
    id,
    role,
    content,
    createdAt,
    ...(native.attachments?.length
      ? { attachmentRefs: native.attachments.map((file) => file.id) }
      : {}),
    ...(Object.keys(native).length
      ? { metadata: { native: JSON.parse(JSON.stringify(native)) as ConversationRecordJson } }
      : {}),
  }));
}

export function restoreRecordMessages(messages: readonly ConversationRecordMessage[]): ChatMessage[] {
  return messages.map(({ metadata, attachmentRefs: _refs, ...message }) => ({
    ...((metadata?.native as Record<string, unknown>) ?? {}),
    ...message,
  }));
}

export interface ConversationRecordsClient {
  list(
    input?: ConversationRecordQuery,
    scope?: ServiceCallScope,
  ): Promise<readonly ConversationRecordSummary[]>;
  get(
    input: ConversationRecordTarget,
    scope?: ServiceCallScope,
  ): Promise<ConversationRecordSnapshot | null>;
  getSummary?(input: ConversationRecordTarget, scope?: ServiceCallScope): Promise<ConversationRecordSummary | null>;
  getForDisplay?(input: ConversationRecordTarget, scope?: ServiceCallScope): Promise<ConversationRecordSnapshot | null>;
  readToolOutput?(input: { id: string; messageId: string; offset: number }, scope?: ServiceCallScope): Promise<ToolOutputPage | null>;
  events(
    input: ConversationRecordEventsQuery,
    scope?: ServiceCallScope,
  ): Promise<ConversationRecordEventPage>;
  operation(
    id: string,
    operationId: string,
    scope?: ServiceCallScope,
  ): Promise<ConversationRecordReceipt | null>;
  changes(
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<ConversationRecordChange>;
  create(
    input?: ConversationRecordCreate,
    scope?: ServiceCallScope,
  ): Promise<ConversationRecordSnapshot>;
  commit(
    input: ConversationRecordCommit,
    scope?: ServiceCallScope,
  ): Promise<ConversationRecordCommitResult>;
  remove(
    input: ConversationRecordRemove,
    scope?: ServiceCallScope,
  ): Promise<ConversationRecordSnapshot>;
}

/** Hashes pure message content in stable key order; metadata edits and removals change the boundary. */
export async function recordHistoryBase(
  messages: readonly ConversationRecordMessage[],
): Promise<ConversationRecordHistoryBase> {
  const encoded = new TextEncoder().encode(stableJson(messages));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
  return {
    messageCount: messages.length,
    hash: [...new Uint8Array(digest)]
      .map((value) => value.toString(16).padStart(2, "0"))
      .join(""),
  };
}

export async function matchesRecordHistory(
  base: ConversationRecordHistoryBase,
  messages: readonly ConversationRecordMessage[],
): Promise<boolean> {
  return (
    messages.length >= base.messageCount &&
    (await recordHistoryBase(messages.slice(0, base.messageCount))).hash ===
      base.hash
  );
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value);
}

/** Typed client over already granted, instance-pinned handles; it never creates or selects a provider. */
export function conversationRecordsClient(handles: {
  readonly query: ServiceHandle;
  readonly write: ServiceHandle;
}): ConversationRecordsClient {
  const get: ConversationRecordsClient["get"] = (input, scope) =>
    handles.query.call("get", input, scope) as Promise<ConversationRecordSnapshot | null>;
  const query = <T>(method: string, input: unknown, scope: ServiceCallScope | undefined, fallback: () => Promise<T>) =>
    (handles.query.call(method, input, scope) as Promise<T>).catch((error: unknown) => {
      if ((error as { code?: string } | null)?.code === "METHOD") return fallback();
      throw error;
    });
  return {
    list: async (input = {}, scope) =>
      (await handles.query.call(
        "list",
        input,
        scope,
      )) as readonly ConversationRecordSummary[],
    get,
    getSummary: (input, scope) => query("getSummary", input, scope, async () => {
      const record = await get(input, scope);
      if (!record) return null;
      const { messages: _messages, draft: _draft, ...summary } = record;
      return summary;
    }),
    getForDisplay: (input, scope) => query("getForDisplay", input, scope, async () => {
      const record = await get(input, scope);
      return record && { ...record, messages: record.messages.map((message) =>
        message.role === "tool" ? { ...message, ...toolOutputPreview(message.content) } : message) };
    }),
    readToolOutput: (input, scope) => query("readToolOutput", input, scope, async () => {
      const record = await get({ id: input.id }, scope);
      const message = record?.messages.find(({ id, role }) => id === input.messageId && role === "tool");
      return message ? sliceToolOutputPage(message.content, input.offset) : null;
    }),
    events: async (input, scope) =>
      (await handles.query.call(
        "events",
        input,
        scope,
      )) as ConversationRecordEventPage,
    operation: async (id, operationId, scope) =>
      (await handles.query.call(
        "operation",
        { id, operationId },
        scope,
      )) as ConversationRecordReceipt | null,
    changes: (scope) =>
      handles.query.subscribe(
        "changed",
        scope,
      ) as AsyncIterableIterator<ConversationRecordChange>,
    create: async (input = {}, scope) =>
      (await handles.write.call(
        "create",
        input,
        scope,
      )) as ConversationRecordSnapshot,
    commit: async (input, scope) =>
      (await handles.write.call(
        "commit",
        input,
        scope,
      )) as ConversationRecordCommitResult,
    remove: async (input, scope) =>
      (await handles.write.call(
        "remove",
        input,
        scope,
      )) as ConversationRecordSnapshot,
  };
}
