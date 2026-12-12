import type { ConversationExecutorRef } from "./conversation-executors";
import type { ModelSelection } from "./models";

export const CONVERSATION_RUNS_CONTRACT = {
  contract: "yomni.conversations.runs",
  apiVersion: 1,
} as const;
export const CONVERSATION_INPUT_BUSY = "CONVERSATION_INPUT_BUSY";
export const CONVERSATION_INTERACTIONS_CONTRACT = {
  contract: "yomni.conversations.interactions",
  apiVersion: 1,
} as const;
/** Interaction providers retain their own validation and settlement lifecycle. */
export const RUN_QUESTIONS_CONTRACT = {
  contract: "yomni.run.questions",
  apiVersion: 1,
} as const;

export interface ConversationRunAttachment {
  readonly name: string;
  readonly mimeType?: string;
  readonly bytes: readonly number[];
}

export interface ConversationRunStart {
  readonly sessionId: string;
  readonly content: string;
  readonly selection: ModelSelection;
  readonly executor?: ConversationExecutorRef;
  readonly attachments?: readonly ConversationRunAttachment[];
  /** Stable transport message identity. Replays return the original receipt. */
  readonly idempotencyKey: string;
}

export interface ConversationRunTarget {
  readonly sessionId: string;
  readonly runId?: string;
}

export interface ConversationRunSnapshot {
  readonly runId?: string;
  readonly status:
    | "unknown"
    | "starting"
    | "running"
    | "pause-requested"
    | "paused"
    | "completed"
    | "cancelled"
    | "failed"
    | "interrupted";
  readonly text: string;
  readonly thinking?: string;
  readonly toolHints?: readonly string[];
  readonly waitingForInput?: boolean;
  readonly attachments?: readonly ConversationRunAttachment[];
}

export interface SubmittedRunStatus {
  readonly busy: boolean;
  readonly outcome: "running" | "completed" | "failed" | "cancelled" | "interrupted" | "unknown";
  readonly modelIssue?: import("./model-errors").ModelConnectionError;
}

export interface ConversationRunQuestion {
  readonly attachmentDraftId?: string;
  readonly id: string;
  readonly title: string;
  readonly options: readonly {
    readonly id: string;
    readonly title: string;
    readonly description?: string;
  }[];
  readonly multiSelect?: boolean;
  readonly allowOther?: boolean;
  readonly skippable?: boolean;
  readonly freeText?: boolean;
}

export interface ConversationRunInteraction {
  readonly id: string;
  readonly kind: "approval" | "question";
  readonly title: string;
  readonly description?: string;
  readonly choices?: readonly { readonly id: string; readonly title: string }[];
  readonly questions?: readonly ConversationRunQuestion[];
}

export interface ConversationRunResponse extends ConversationRunTarget {
  readonly id: string;
  /** Structured questions accept the provider's JSON answers envelope. */
  readonly value: boolean | string | null;
}
