/** Provider-owned embedding requests. Credentials stay in the selected provider. */
export const MODEL_EMBEDDINGS_CONTRACT = {
  contract: "yomni.models.embeddings",
  apiVersion: 1,
} as const;
export interface ModelEmbeddingsRequest {
  readonly profileId: string;
  readonly model: string;
  readonly texts: readonly string[];
}
export interface ResolvedModelTransport {
  readonly profile: import("./model-profiles").ModelProfile;
  readonly model: string;
  readonly provider: import("./model-profiles").ModelProviderReference;
}
export const MODEL_WORKER_TRANSPORT_CONTRACT = {
  contract: "yomni.models.worker-transport",
  apiVersion: 1,
  transport: "reference",
} as const;
export interface ModelWorkerTransportRequest {
  readonly profileId: string;
  readonly model: string;
  /** The native client's wire format. Omission retains the Chat Completions worker endpoint. */
  readonly protocol?: "anthropic-messages" | "openai-responses";
  readonly reasoningEffort?: import("./model-profiles").ReasoningEffort;
  /** Explicit user selection for a provider's priority tier. */
  readonly fastMode?: boolean;
  /** Optional delegated lifetime can only shorten the calling activation's lease. */
  readonly lifetime?: AbortSignal;
}
/** Only an ephemeral loopback credential is exposed, never a configured provider credential. */
export interface ModelWorkerTransportLease {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  /** Native tool routes operated by this model connection for the life of the lease. */
  readonly nativeTools?: {
    readonly webSearch?: boolean;
    readonly imageGeneration?: boolean;
  };
  readonly signal: AbortSignal;
  release(): Promise<void>;
}
