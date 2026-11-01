import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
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
} from "@anypal/contracts/conversation-records";

export interface ConversationRecordsClient {
  list(
    input?: ConversationRecordQuery,
    scope?: ServiceCallScope,
  ): Promise<readonly ConversationRecordSummary[]>;
  get(
    input: ConversationRecordTarget,
    scope?: ServiceCallScope,
  ): Promise<ConversationRecordSnapshot | null>;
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
  return {
    list: async (input = {}, scope) =>
      (await handles.query.call(
        "list",
        input,
        scope,
      )) as readonly ConversationRecordSummary[],
    get: async (input, scope) =>
      (await handles.query.call(
        "get",
        input,
        scope,
      )) as ConversationRecordSnapshot | null,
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
