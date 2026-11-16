import type {
  ChatMessage,
  ContextCheckpoint,
  PendingRunObservation,
  RunLifecycle,
  SessionEvent,
  ToolExecutionCheckpoint,
  ConversationSummary,
} from "./session";
import type {
  ConversationRecordCommit,
  ConversationRecordHistoryBase,
  ConversationRecordReceipt,
} from "./conversation-records";

export const RUN_STATE_OWNER = "yomni.run-state";
export const RUN_STATE_QUERY = {
  contract: "yomni.runs.state.query",
  apiVersion: 1,
} as const;
export const RUN_STATE_WRITE = {
  contract: "yomni.runs.state.write",
  apiVersion: 1,
} as const;
export const RUN_JOURNAL_QUERY = {
  contract: "yomni.runs.journal.query",
  apiVersion: 1,
} as const;
export const RUN_JOURNAL_WRITE = {
  contract: "yomni.runs.journal.write",
  apiVersion: 1,
} as const;

/** Execution facts, queues and replay checkpoints. Conversation content has a separate owner. */
export interface RunSessionData {
  readonly run?: RunLifecycle;
  readonly toolExecution?: ToolExecutionCheckpoint;
  readonly pendingInputs: readonly ChatMessage[];
  readonly pendingObservations: readonly PendingRunObservation[];
  readonly contextCheckpoint?: ContextCheckpoint;
  readonly goal?: ConversationSummary["goal"];
  /** Bound at run start; original model input must survive until an uncommitted result is saved. */
  readonly inputHistory?: ConversationRecordHistoryBase;
  readonly inputClosed?: boolean;
}
/** Retried run output adds its own messages/events; user metadata and composer state stay owned by their writers. */
export type RunRecordAppend = Pick<
  ConversationRecordCommit,
  "id" | "expectedRevision" | "appendMessages" | "events"
> & {
  readonly operationId: string;
};
export interface PendingRunCommit {
  readonly operationId: string;
  readonly owner: string;
  readonly sessionId: string;
  readonly recordCommit: RunRecordAppend;
  readonly recordBase: ConversationRecordHistoryBase;
  readonly next: RunSessionData;
  readonly preparedAt: string;
}
export interface RunSessionSnapshot {
  readonly version: 1;
  readonly sessionId: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly recordRevision?: number;
  readonly data: RunSessionData;
  readonly pendingCommit?: PendingRunCommit;
  readonly lastCommit?: ConversationRecordReceipt;
}
export interface RunSessionCommit {
  readonly sessionId: string;
  readonly expectedRevision: number;
  readonly data: RunSessionData;
}
export interface PrepareRunCommit {
  readonly sessionId: string;
  readonly expectedRevision: number;
  readonly operationId: string;
  readonly recordCommit: RunRecordAppend;
  readonly recordBase: ConversationRecordHistoryBase;
  readonly next: RunSessionData;
}
export interface AcknowledgeRunCommit {
  readonly sessionId: string;
  readonly receipt: ConversationRecordReceipt;
}
export interface RunQueueClaim {
  readonly claimId: string;
  readonly messages: readonly ChatMessage[];
}
export interface RunQueueView {
  readonly inputs: readonly ChatMessage[];
  readonly claimedIds: readonly string[];
  readonly closed: boolean;
}
export interface RunQueueRead {
  readonly messages: readonly ChatMessage[];
  readonly claimId?: string;
  readonly closed: boolean;
}
export interface RunQueueChange {
  readonly content?: string;
  readonly remove?: boolean;
  readonly move?: "up" | "down";
  readonly steer?: true;
}
export type RunJournalEvent = SessionEvent;
export interface RunStateChange {
  readonly sessionId: string;
  readonly revision: number;
  readonly kind: "state" | "prepared" | "acknowledged" | "deleted";
}
