import type { ReasoningEffort } from "./models";
import type { TokenUsage } from "./session";

/** A configured model that supports background OpenAI-compatible requests. */
export interface PluginBackgroundModel {
  readonly id: string;
  readonly label: string;
  readonly provider: string;
}

/** A short-lived, host-owned endpoint. Release it when the consumer stops. */
export interface PluginBackgroundModelLease {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  release(): Promise<void>;
}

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

export interface PluginBackgroundModelsApi {
  list(): Promise<readonly PluginBackgroundModel[]>;
  lease(modelId: string): Promise<PluginBackgroundModelLease>;
  /** Text API and account models, including transports that cannot provide a raw HTTP lease. */
  listTextModels(): Promise<readonly PluginTextModel[]>;
  /** One tool-free inference, owned by this activation; does not create conversation history. */
  complete(
    request: PluginTextCompletionRequest,
    signal?: AbortSignal,
  ): Promise<PluginTextCompletionResult>;
  /** Models explicitly enabled for embeddings in model settings. */
  listEmbeddings(): Promise<readonly PluginBackgroundModel[]>;
  /** Vectorize texts without exposing provider credentials to the plugin. */
  embed(
    modelId: string,
    texts: readonly string[],
  ): Promise<readonly (readonly number[])[]>;
}
