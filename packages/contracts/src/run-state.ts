import type {
  ChatMessage,
  ContextCheckpoint,
  PendingRunObservation,
  RunId,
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
import type { ModelSelection } from "./model-profiles";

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
export const RUN_TOOL_WAIT = {
  contract: "yomni.runs.tool-wait",
  apiVersion: 1,
} as const;

/** The plain managed chat invocation needed to continue the same run. */
export interface RecoverableRunInvocation {
  readonly selection: ModelSelection;
  readonly projectId?: string;
  readonly workspacePath?: string;
}

export interface ToolWaitIdentity {
  readonly sessionId: string;
  readonly runId: string;
  readonly callId: string;
}

/** A source asserts that it is still waiting for the user before any tool effect. */
export interface ToolWaitIntent extends ToolWaitIdentity {
  readonly kind: "question" | "approval";
  readonly tool: string;
  readonly toolOwner: string;
  readonly fingerprint: string;
  readonly workspacePath?: string;
}

/** The original source may advance this record only once, before resuming execution. */
export interface PersistedToolWait extends ToolWaitIntent {
  readonly source: string;
  readonly projectId?: string;
  readonly decision?: ToolWaitDecision;
}

export type ToolWaitDecision =
  | { readonly type: "answer"; readonly answer: unknown; readonly attachments?: readonly import("./session").Attachment[] }
  | { readonly type: "allow" | "deny" | "cancel" };

export function matchesToolWait(
  data: RunSessionData,
  wait: ToolWaitIntent,
): boolean {
  const { run, toolExecution } = data;
  if (
    !run?.recoverableInvocation ||
    run.runId !== wait.runId ||
    run.status !== "running" ||
    run.phase !== "tool" ||
    run.recoverableInvocation.workspacePath !== wait.workspacePath ||
    toolExecution?.runId !== wait.runId ||
    !toolExecution.dispatched.includes(wait.callId)
  )
    return false;
  const unsettled = (toolExecution.assistant.toolCalls ?? []).filter(
    (call) =>
      !toolExecution.results.some((result) => result.toolCallId === call.id),
  );
  return (
    unsettled.length === 1 &&
    unsettled[0]?.id === wait.callId &&
    unsettled[0]?.name === wait.tool
  );
}

/** Execution facts, queues and replay checkpoints. Conversation content has a separate owner. */
export interface RunSessionData {
  readonly run?: RunLifecycle;
  readonly toolExecution?: ToolExecutionCheckpoint;
  readonly toolWait?: PersistedToolWait;
  readonly pendingInputs: readonly ChatMessage[];
  /** Retained only while the corresponding queued input has not begun execution. */
  readonly queuedStart?: RunQueuedStart;
  readonly pendingObservations: readonly PendingRunObservation[];
  readonly contextCheckpoint?: ContextCheckpoint;
  readonly goal?: ConversationSummary["goal"];
  /** Bound at run start; original model input must survive until an uncommitted result is saved. */
  readonly inputHistory?: ConversationRecordHistoryBase;
  readonly inputClosed?: boolean;
}

export interface RunQueuedStart {
  readonly runId: RunId;
  readonly message: ChatMessage;
  readonly precedingIds: readonly string[];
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
