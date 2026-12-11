import type { ReasoningEffort } from "./model-profiles";
import type { ModelInputRejection } from "./model-errors";
export {
  MODEL_CONNECTION_ERRORS,
  modelConnectionError,
  type ModelConnectionError,
  type ModelInputRejection,
  ModelLimitError,
  ModelRequestFailedError,
  ModelResponseRefusedError,
  ModelStreamInterruptedError,
  isContextLimit,
} from "./model-errors";

/** Cloneable inference protocol. No project, conversation, execution or UI ownership. */
export const MODEL_INFERENCE_CONTRACT = {
  contract: "yomni.models.inference",
  apiVersion: 1,
} as const;
export interface ModelInferenceUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly reasoningTokens?: number;
}
export interface ModelInferenceMessage {
  readonly id: string;
  readonly createdAt: string;
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: string;
  readonly thinking?: string;
  readonly images?: readonly {
    readonly data: string;
    readonly mimeType: string;
  }[];
  readonly toolCallId?: string;
  readonly toolCalls?: readonly {
    readonly id: string;
    readonly name: string;
    readonly input: Readonly<Record<string, unknown>>;
  }[];
  readonly outcome?: string;
  /** Provider-owned replay signatures; never used to resurrect changed visible text. */
  readonly modelBlocks?: readonly Readonly<Record<string, unknown>>[];
}
export interface ModelInferenceTool {
  readonly id: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}
export interface ModelInferenceRequest {
  readonly profileId: string;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
  /** Opaque cache/diagnostic affinity key; has no application-domain semantics. */
  readonly requestId?: string;
  readonly messages: readonly ModelInferenceMessage[];
  readonly tools: readonly ModelInferenceTool[];
  readonly maxOutputTokens?: number;
  readonly extraBody?: Readonly<Record<string, unknown>>;
  /** Combined transport/parameter retries, 0..5. Omitted preserves the existing bound. */
  readonly retryLimit?: number;
  /** Optional protocol projection for a caller-owned dispatcher tool. */
  readonly routing?: { readonly dispatcher: string; readonly search?: string };
}
export type ModelInferenceOutputEvent =
  | {
      readonly type: "message-phase";
      readonly phase: "commentary" | "final_answer";
    }
  | {
      readonly type: "model-blocks";
      readonly blocks: readonly Readonly<Record<string, unknown>>[];
    }
  | { readonly type: "text-delta"; readonly text: string }
  | { readonly type: "thinking-delta"; readonly text: string }
  | {
      readonly type: "tool-input-delta";
      readonly id: string;
      readonly name: string;
      readonly delta: string;
      readonly reset?: boolean;
    }
  | {
      readonly type: "tool-call";
      readonly id: string;
      readonly name: string;
      readonly input: Readonly<Record<string, unknown>>;
    }
  | { readonly type: "completed"; readonly usage?: ModelInferenceUsage };
export interface ModelInferenceFailure {
  readonly kind: "request" | "limit" | "interrupted" | "refused" | "invalid";
  readonly message: string;
  readonly acceptance?: "rejected" | "unknown";
  readonly inputRejection?: ModelInputRejection;
  readonly limit?: "context" | "output";
  readonly canContinueText?: boolean;
  readonly state?:
    | "stream-empty"
    | "thinking-only"
    | "text-partial"
    | "tool-arguments-partial"
    | "tool-calls-complete";
  readonly usage?: ModelInferenceUsage;
}
export interface ModelInferenceRetry {
  readonly type: "transport-retry";
  readonly attempt: number;
  readonly reason: "transport" | "http-status" | "token-parameter";
}
/** Pulling again after a retry checkpoint grants that retry. Return/abort denies it. */
export type ModelInferenceEvent =
  | ModelInferenceOutputEvent
  | ModelInferenceRetry
  | { readonly type: "error"; readonly error: ModelInferenceFailure };
export interface ModelInferenceResult {
  readonly events: readonly ModelInferenceOutputEvent[];
  readonly error?: ModelInferenceFailure;
}
