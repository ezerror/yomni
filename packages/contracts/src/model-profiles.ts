export type ModelProtocol =
  | "openai-chat"
  | "anthropic-messages"
  | "openai-responses";
export interface CliReasoningOption {
  id: string;
  label: string;
  /** Exact native ID a saved selection may use for this model and level.
   * Only the reporting CLI adapter can declare this mapping. */
  variantModelId?: string;
  /** The configured or model-reported initial level, when available. */
  isDefault?: boolean;
}
export type ReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra"
  | "default";

/** Public model picker metadata, excluding endpoints and credentials. */
export interface PluginModelOption {
  readonly profileId: string;
  readonly name: string;
  readonly models: readonly string[];
  readonly efforts?: Readonly<Record<string, readonly ReasoningEffort[]>>;
  readonly defaultEfforts?: Readonly<Record<string, ReasoningEffort>>;
  readonly modelLifecycle?: Readonly<Record<string, ModelLifecycle>>;
  /** Presence selects CLI-native reasoning semantics, including an empty option list.
   * IDs are opaque provider values. Only send a supported native ID. */
  readonly cliReasoningOptions?: Readonly<
    Record<string, readonly CliReasoningOption[]>
  >;
}

/** Presentation-ready chat choices. Endpoints and credentials remain with the model owner. */
export interface ModelConversationOption {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly vision: boolean;
  readonly efforts: readonly ReasoningEffort[];
  readonly defaultEffort: ReasoningEffort;
  readonly agentRuntime?: string;
}
export interface ModelConversationRequest {
  readonly modelId?: string;
  readonly workspaceGuard?: "ask" | "allow";
  readonly locale?: string;
}
export interface ModelConversationRequestPolicy {
  readonly confirmation?: {
    readonly title: string;
    readonly message: string;
    readonly detail: string;
    readonly confirmLabel: string;
    readonly cancelLabel: string;
  };
}

export interface ModelRuntimeBudget {
  /** Explicit provider-documented combined input/output window; never inferred from ID. */
  readonly contextWindowTokens?: number;
  /** Conservative input estimation units, not provider tokens. */
  readonly contextInputBudget?: number;
  readonly maxOutputTokens?: number;
}

/** A vendor announcement for the API endpoint configured on this connection. */
export interface ModelLifecycle {
  readonly state: "deprecated" | "retirement-due" | "retired";
  readonly retirementDate: string;
  readonly replacementModel: string;
  readonly sourceUrl: string;
}

export type ModelWorkerRoutes = Readonly<
  Partial<
    Record<"openai-responses" | "anthropic-messages", "direct" | "compatible">
  >
>;

export interface ModelProfile {
  /** Native connection for an alternate inference route owned by the same provider. */
  readonly nativeProfileId?: string;
  /** Available harnesses. Metadata only; runtime authority is resolved per run. */
  readonly harnesses?: readonly AgentHarnessOption[];
  /** Provider-owned per-model endpoints. An absent entry offers no worker route. */
  readonly workerRoutes?: Readonly<Record<string, ModelWorkerRoutes>>;
  /** Optional durable binding; a provider need not be running to edit configuration. */
  readonly runtimeProvider?: ModelProviderKey;
  /** Defaults to chat when the caller does not select another purpose. */
  readonly purpose?: "chat" | "embedding";
  /** Resolved catalog facts; never persisted as user overrides. */
  readonly modelCatalog?: Readonly<
    Record<string, import("./model-configuration").CatalogModel>
  >;
  /** API-specific lifecycle facts. Kept separate from persisted user choices. */
  readonly modelLifecycle?: Readonly<Record<string, ModelLifecycle>>;
  readonly connection?: import("./model-configuration").ModelConnection;
  readonly providerId?: string;
  readonly modelConfigurations?: Readonly<
    Record<string, import("./model-configuration").ModelConfiguration>
  >;
  readonly headers?: Readonly<Record<string, string>>;
  readonly modelBudgets?: Readonly<Record<string, ModelRuntimeBudget>>;
  readonly contextInputBudget?: number;
  readonly promptCaching?: boolean;
  readonly enabled: boolean;
  readonly id: string;
  readonly name: string;
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly availableModels?: readonly string[];
  /** Explicitly added IDs, retained when disabled. */
  readonly manualModels?: readonly string[];
  readonly hasApiKey: boolean;
  readonly updatedAt: string;
}

export interface SaveModelProfileInput {
  /** null clears a saved binding and restores automatic provider resolution. */
  readonly runtimeProvider?: ModelProviderKey | null;
  readonly purpose?: "chat" | "embedding";
  readonly providerId?: string;
  readonly modelConfigurations?: Readonly<
    Record<string, import("./model-configuration").ModelConfiguration>
  >;
  readonly headers?: Readonly<Record<string, string>>;
  readonly modelBudgets?: Readonly<Record<string, ModelRuntimeBudget>>;
  readonly contextInputBudget?: number;
  readonly promptCaching?: boolean;
  readonly enabled?: boolean;
  readonly id?: string;
  readonly name: string;
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly availableModels?: readonly string[];
  /** Explicitly added IDs, including disabled models. */
  readonly manualModels?: readonly string[];
  /** Empty means preserve the existing secret while editing. */
  readonly apiKey?: string;
}

export interface DiscoverModelsInput {
  readonly purpose?: "chat" | "embedding";
  readonly headers?: Readonly<Record<string, string>>;
  readonly profileId?: string;
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly seedModels: readonly string[];
}

export interface ModelSelection {
  /** Public runtime service ID. Omitted preserves the configured default harness. */
  readonly harness?: string | undefined;
  /** CLI-native option identifier. API requests continue to use reasoningEffort. */
  readonly fastMode?: boolean | undefined;
  readonly cliReasoning?: string | undefined;
  readonly profileId: string;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
}

export interface AgentHarnessOption {
  readonly id: string;
  /** The owning provider's runtime service when the saved route ID has a different name. */
  readonly runtimeId?: string;
  readonly name: string;
  readonly provider: string;
  /** Wire protocol required by a native worker. Omitted for ModelAdapter consumers. */
  readonly protocol?: ModelProtocol;
  readonly directReasoningEfforts?: readonly ReasoningEffort[];
  /** Engine-advertised model options for direct subscription routes. */
  readonly subscriptionModelReasoningEfforts?: Readonly<
    Record<string, readonly ReasoningEffort[]>
  >;
  /** Exact model IDs that the runtime reports as supporting the priority tier. */
  readonly directFastModels?: readonly string[];
}

export type {
  CatalogModel,
  ModelCatalogSnapshot,
  ModelConfiguration,
  ModelConnection,
} from "./model-configuration";

/** Model metadata and configuration ownership; transport/agent loops are separate providers. */
export const MODEL_PROFILES_CONTRACT = {
  contract: "yomni.models.profiles",
  apiVersion: 1,
} as const;
export const MODEL_OPERATIONS_CONTRACT = {
  contract: "yomni.models.operations",
  apiVersion: 1,
} as const;
export const MODEL_CATALOG_CONTRACT = {
  contract: "yomni.models.catalog",
  apiVersion: 1,
} as const;
export const MODEL_SELECTION_CONTRACT = {
  contract: "yomni.models.selection",
  apiVersion: 1,
} as const;
export const MODEL_PROVIDERS_CONTRACT = {
  contract: "yomni.models.providers",
  apiVersion: 1,
} as const;
export const MODEL_CREDENTIALS_CONTRACT = {
  contract: "yomni.models.credentials",
  apiVersion: 1,
} as const;

/** A provider publishes metadata; executable service ownership is bound to its caller. */
export interface ModelProviderPublication {
  readonly id: string;
  readonly kind: "api" | "cli" | "account";
  readonly protocols?: readonly ModelProtocol[];
  readonly workerProtocols?: readonly ModelProtocol[];
  readonly profiles: readonly ModelProfile[];
  readonly service: {
    readonly id: string;
    readonly contract: string;
    readonly apiVersion: number;
    readonly transport?: "clone" | "reference";
  };
  readonly endpoints?: ModelProviderPublication["service"];
  readonly embeddings?: ModelProviderPublication["service"];
  readonly workerTransport?: ModelProviderPublication["service"];
  /** Optional reference runtime for a CLI provider that accepts scoped host capabilities. */
  readonly agentRuntime?: ModelProviderPublication["service"];
}
export interface ModelProviderReference {
  readonly workerProtocols?: readonly ModelProtocol[];
  readonly owner: string;
  readonly id: string;
  readonly kind: ModelProviderPublication["kind"];
  readonly service: ModelProviderPublication["service"];
  readonly embeddings?: ModelProviderPublication["service"];
  readonly workerTransport?: ModelProviderPublication["service"];
  readonly agentRuntime?: ModelProviderPublication["service"];
}
export interface ModelProviderKey {
  readonly owner: string;
  readonly id: string;
}
export interface ResolvedModelSelection {
  readonly profile: ModelProfile;
  readonly selection: ModelSelection;
  readonly provider: ModelProviderReference;
}

/** Explicit credential permission is separate from picker metadata and profile writes. */
export interface ResolvedModelCredentials {
  readonly profile: ModelProfile;
  readonly apiKey: string;
}
export interface ModelCredentialsInput {
  readonly id: string;
  /** Configuration can inspect a disabled profile; inference always requires enabled selection. */
  readonly purpose?: "inference" | "configuration";
}
