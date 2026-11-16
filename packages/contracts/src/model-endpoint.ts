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
/** API provider-owned configuration discovery and health checks. */
export const MODEL_ENDPOINT_CONTRACT = {
  contract: "yomni.models.endpoint",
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
}
export type ModelEndpointProviderReference = ModelProviderReference & {
  readonly kind: "api";
};
export interface ModelEndpointTestResult {
  readonly model: string;
  readonly checkedAt: string;
  readonly elapsedMs: number;
}
