export type ModelProtocol = "openai-chat" | "anthropic-messages";
export type ReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "default";

/** Public model picker metadata, excluding endpoints and credentials. */
export interface PluginModelOption {
  readonly profileId: string;
  readonly name: string;
  readonly models: readonly string[];
  readonly efforts?: Readonly<Record<string, readonly ReasoningEffort[]>>;
  readonly defaultEfforts?: Readonly<Record<string, ReasoningEffort>>;
  /** Presence selects CLI-native reasoning semantics, including an empty option list.
   * IDs are opaque provider values. Omit selection.cliReasoning to follow the CLI default. */
  readonly cliReasoningOptions?: Readonly<
    Record<string, readonly import("./connections").CliReasoningOption[]>
  >;
}

export interface ModelRuntimeBudget {
  /** Explicit provider-documented combined input/output window; never inferred from ID. */
  readonly contextWindowTokens?: number;
  /** Conservative input estimation units, not provider tokens. */
  readonly contextInputBudget?: number;
  readonly maxOutputTokens?: number;
}

export interface ModelProfile {
  /** Optional durable binding; a provider need not be running to edit configuration. */
  readonly runtimeProvider?: ModelProviderKey;
  /** Absent on older profiles, which are conversation models. */
  readonly purpose?: "chat" | "embedding";
  /** Resolved catalog facts; never persisted as user overrides. */
  readonly modelCatalog?: Readonly<
    Record<string, import("./model-configuration").CatalogModel>
  >;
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
  /** Explicitly added IDs, retained when disabled. Absent on legacy profiles. */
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
  /** CLI-native option identifier. API requests continue to use reasoningEffort. */
  readonly cliReasoning?: string | undefined;
  readonly profileId: string;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
}

export type {
  CatalogModel,
  ModelCatalogSnapshot,
  ModelConfiguration,
  ModelConnection,
} from "./model-configuration";

/** Model metadata and configuration ownership; transport/agent loops are separate providers. */
export const MODEL_PROFILES_CONTRACT = {
  contract: "pal.models.profiles",
  apiVersion: 1,
} as const;
export const MODEL_OPERATIONS_CONTRACT = {
  contract: "pal.models.operations",
  apiVersion: 1,
} as const;
export const MODEL_CATALOG_CONTRACT = {
  contract: "pal.models.catalog",
  apiVersion: 1,
} as const;
export const MODEL_SELECTION_CONTRACT = {
  contract: "pal.models.selection",
  apiVersion: 1,
} as const;
export const MODEL_PROVIDERS_CONTRACT = {
  contract: "pal.models.providers",
  apiVersion: 1,
} as const;
export const MODEL_CREDENTIALS_CONTRACT = {
  contract: "pal.models.credentials",
  apiVersion: 1,
} as const;

/** A provider publishes metadata; executable service ownership is bound to its caller. */
export interface ModelProviderPublication {
  readonly id: string;
  readonly kind: "api" | "cli" | "account";
  readonly protocols?: readonly ModelProtocol[];
  readonly profiles: readonly ModelProfile[];
  readonly service: {
    readonly id: string;
    readonly contract: string;
    readonly apiVersion: number;
    readonly transport?: "clone" | "reference";
  };
}
export interface ModelProviderReference {
  readonly owner: string;
  readonly id: string;
  readonly kind: ModelProviderPublication["kind"];
  readonly service: ModelProviderPublication["service"];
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
