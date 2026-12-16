import type { ConversationExecutorRef } from "./conversation-executors";
import type { ModelSelection } from "./models";

export const CONVERSATION_RUNS_CONTRACT = {
  contract: "yomni.conversations.runs",
  apiVersion: 1,
} as const;
export const CONVERSATION_INPUT_BUSY = "CONVERSATION_INPUT_BUSY";
/** Public, path-free fallbacks for run.failed and persisted run errors. */
export const RUN_SAVE_MESSAGES = {
  busy: "A file needed to save the task is in use. Wait a moment, then reopen the conversation and check the last reply before sending again.",
  full: "There is not enough space to save the task. Free up disk space, then reopen the conversation and check the last reply.",
  failed: "The task stopped because its state could not be saved. Check storage, then reopen the conversation and check the last reply.",
} as const;

export function runSaveIssue(
  message: string | undefined,
): keyof typeof RUN_SAVE_MESSAGES | undefined {
  if (message === RUN_SAVE_MESSAGES.busy) return "busy";
  if (message === RUN_SAVE_MESSAGES.full) return "full";
  if (
    message === RUN_SAVE_MESSAGES.failed ||
    // Older releases persisted the Chinese fallback in every language.
    message === "任务状态保存失败；已停止执行。请检查存储，重新打开对话后确认恢复状态。"
  )
    return "failed";
}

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
