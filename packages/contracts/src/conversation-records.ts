/** JSON content persisted by the record owner, without execution or project services. */
export type ConversationRecordJson =
  | null
  | boolean
  | number
  | string
  | readonly ConversationRecordJson[]
  | { readonly [key: string]: ConversationRecordJson };

export const CONVERSATION_RECORDS_OWNER = "yomni.conversations";
export const CONVERSATION_RECORDS_QUERY = {
  contract: "yomni.conversations.records.query",
  apiVersion: 1,
} as const;
export const CONVERSATION_RECORDS_WRITE = {
  contract: "yomni.conversations.records.write",
  apiVersion: 1,
} as const;

/** Pure message content. Producer-specific presentation facts may be retained in metadata. */
export interface ConversationRecordMessage {
  readonly id: string;
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: string;
  readonly createdAt: string;
  readonly attachmentRefs?: readonly string[];
  readonly metadata?: Readonly<Record<string, ConversationRecordJson>>;
}
export interface ConversationRecordDraft {
  readonly content: string;
  readonly attachmentRefs: readonly string[];
}
export interface ConversationRecordPatch {
  readonly title?: string;
  /** A relation only; null removes it without deleting the conversation. */
  readonly projectId?: string | null;
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly preferences?: ConversationRecordPreferences;
}
/** Saved choices and relationships; active executions and queue claims belong to the run owner. */
export interface ConversationRecordPreferences {
  readonly modelSelection?: Readonly<Record<string, ConversationRecordJson>>;
  readonly executorSelection?: Readonly<Record<string, ConversationRecordJson>>;
  readonly goalObjective?: string;
  readonly presentation?: Readonly<Record<string, ConversationRecordJson>>;
  readonly references?: Readonly<Record<string, ConversationRecordJson>>;
}
export interface ConversationRecordInputEvent {
  readonly type: string;
  readonly payload: ConversationRecordJson;
}
export interface ConversationRecordSnapshot {
  readonly version: 1;
  readonly id: string;
  readonly projectId?: string;
  readonly title: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly preferences: ConversationRecordPreferences;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revision: number;
  /** One cursor per durable commit, including commits carrying several producer events. */
  readonly cursor: number;
  readonly messages: readonly ConversationRecordMessage[];
  readonly draft: ConversationRecordDraft | null;
  readonly attachmentRefs: readonly string[];
  readonly deletedAt?: string;
}
export type ConversationRecordSummary = Omit<
  ConversationRecordSnapshot,
  "messages" | "draft"
>;
export interface ConversationRecordCreate {
  readonly id?: string;
  readonly title?: string;
  readonly projectId?: string;
  /** Initial content and producer events share the single created boundary at cursor/revision 1. Creation has no commit receipt; callers needing uncertain-response recovery supply id and query it. */
  readonly initial?: {
    readonly pinned?: boolean;
    readonly archived?: boolean;
    readonly preferences?: ConversationRecordPreferences;
    readonly messages?: readonly ConversationRecordMessage[];
    readonly draft?: ConversationRecordDraft | null;
    readonly attachmentRefs?: readonly string[];
    readonly events?: readonly ConversationRecordInputEvent[];
  };
}
export interface ConversationRecordQuery {
  /** Omitted lists all records; null selects records without a project relation. */
  readonly projectId?: string | null;
  readonly includeDeleted?: boolean;
}
export interface ConversationRecordTarget {
  readonly id: string;
  readonly includeDeleted?: boolean;
}
export interface ConversationRecordEventsQuery {
  readonly id: string;
  readonly after?: number;
  readonly limit?: number;
}
export interface ConversationRecordRemove {
  readonly id: string;
  /** Retrying the same deleted revision returns its tombstone and retries erasure. */
  readonly expectedRevision: number;
}
export interface ConversationRecordCommit {
  readonly id: string;
  readonly expectedRevision: number;
  /** Retry the same effects after an uncertain response; a revised CAS precondition keeps the original receipt. */
  readonly operationId?: string;
  readonly patch?: ConversationRecordPatch;
  readonly messages?: readonly ConversationRecordMessage[];
  readonly appendMessages?: readonly ConversationRecordMessage[];
  /** Null clears a persisted composer draft. */
  readonly draft?: ConversationRecordDraft | null;
  /** Extra references not embedded in a message or composer draft. */
  readonly attachmentRefs?: readonly string[];
  readonly events?: readonly ConversationRecordInputEvent[];
}
export interface ConversationRecordReceipt {
  readonly operationId: string;
  readonly revision: number;
  readonly cursor: number;
}
/** A content boundary for consumers that must detect history edits while permitting later appends. */
export interface ConversationRecordHistoryBase {
  readonly messageCount: number;
  readonly hash: string;
}
export interface ConversationRecordCommitResult
  extends ConversationRecordSnapshot {
  /** The original operation's boundary, even if the returned record has since advanced. */
  readonly operation?: ConversationRecordReceipt;
}
export interface ConversationRecordChange {
  readonly id: string;
  readonly revision: number;
  readonly cursor: number;
  readonly time: string;
  readonly kind: "created" | "committed" | "deleted";
  readonly attachmentRefs: readonly string[];
  readonly releasedAttachmentRefs: readonly string[];
  readonly events: readonly ConversationRecordInputEvent[];
  readonly operationId?: string;
}
export interface ConversationRecordEventPage {
  readonly events: readonly ConversationRecordChange[];
  readonly nextCursor: number;
  readonly revision: number;
  readonly hasMore: boolean;
}
