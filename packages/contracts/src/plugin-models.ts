import type { ReasoningEffort } from "./model-profiles";
import type { TokenUsage } from "./session";

/** A configured model that supports background OpenAI-compatible requests. */
export interface PluginBackgroundModel {
  readonly id: string;
  readonly label: string;
  readonly provider: string;
}

/** A provider-owned loopback endpoint; its token is not a vendor credential. */
export type PluginBackgroundModelLease =
  import("./model-background-transport").ModelWorkerTransportLease;

/** Public settings metadata only; provider endpoints and credentials stay in the host. */
export interface PluginTextModel extends PluginBackgroundModel {
  readonly reasoningEfforts: readonly ReasoningEffort[];
  readonly defaultReasoningEffort: ReasoningEffort;
  readonly supportsExtraBody: boolean;
}

export interface PluginTextCompletionRequest {
  readonly modelId: string;
  readonly prompt: string;
  readonly system?: string;
  /** Positive output budget. Omission follows the model's configured budget. */
  readonly maxOutputTokens?: number;
  readonly reasoningEffort?: ReasoningEffort;
  /** Adds a JSON-only instruction; the consumer still validates its response schema. */
  readonly responseFormat?: "text" | "json";
  /** Additional JSON parameters for a model advertising supportsExtraBody. */
  readonly extraBody?: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
}

export interface PluginTextCompletionResult {
  readonly text: string;
  readonly usage?: TokenUsage;
}
