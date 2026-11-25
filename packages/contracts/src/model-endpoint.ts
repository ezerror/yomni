import type {
  DiscoverModelsInput,
  ModelProviderKey,
  ModelProviderReference,
  ModelProtocol,
  CatalogModel,
} from "./model-profiles";

/** Owner metadata selection; does not expose credentials or perform network I/O. */
export const MODEL_ENDPOINT_SELECTION_CONTRACT = {
  contract: "yomni.models.endpoints",
  apiVersion: 1,
} as const;
/** API provider-owned discovery, health checks and account usage. */
export const MODEL_ENDPOINT_CONTRACT = {
  contract: "yomni.models.endpoint",
  apiVersion: 1,
} as const;
/** Read-only usage for an API provider's configured connections. */
export const MODEL_ENDPOINT_USAGE_CONTRACT = {
  contract: "yomni.models.endpoint-usage",
  apiVersion: 1,
} as const;
export interface ModelEndpointSelection {
  readonly profileId?: string;
  readonly protocol: ModelProtocol;
  readonly runtimeProvider?: ModelProviderKey;
}
export interface ModelEndpointRequest extends DiscoverModelsInput {
  readonly runtimeProvider?: ModelProviderKey;
  readonly catalogModels?: readonly Pick<CatalogModel, "id" | "output">[];
}
export interface ModelEndpointTestRequest extends ModelEndpointRequest {
  readonly model: string;
  /** Request a two-step, side-effect-free streaming tool round trip. */
  readonly harnessRoute?: {
    readonly protocol:
      | "model-adapter"
      | "openai-responses"
      | "anthropic-messages";
    /** Draft override. Omission uses the saved route, null tests the primary connection. */
    readonly endpoint?: {
      readonly baseUrl: string;
      readonly model?: string;
    } | null;
  };
}
export type ModelEndpointProviderReference = ModelProviderReference & {
  readonly kind: "api";
};
export interface ModelEndpointTestResult {
  readonly model: string;
  readonly checkedAt: string;
  readonly elapsedMs: number;
  readonly routeCheck?:
    | "passed"
    | "connection"
    | "tool-call"
    | "tool-result"
    | "endpoint";
}

/** Provider-reported API balance and allowance; no credentials or inferred spend. */
export interface ModelProviderUsage {
  readonly state: "ready" | "unsupported" | "unavailable";
  readonly providerName?: string;
  readonly dashboardUrl?: string;
  readonly observedAt?: number;
  readonly balances?: readonly {
    readonly currency: string;
    readonly total: string;
    readonly toppedUp: string;
    readonly granted: string;
  }[];
  readonly account?: import("./model-account-status").ModelAccountStatus;
  readonly available?: boolean;
  readonly noPlan?: boolean;
  readonly stale?: boolean;
  readonly error?:
    | "auth"
    | "network"
    | "rate-limited"
    | "invalid-response"
    | "no-credentials";
}
export interface ModelProviderUsageRequest {
  readonly profileId: string;
  readonly forceRefresh?: boolean;
}
export interface ModelEndpointUsageEntry {
  readonly profileId: string;
  readonly profileName: string;
  readonly usage: ModelProviderUsage;
}
