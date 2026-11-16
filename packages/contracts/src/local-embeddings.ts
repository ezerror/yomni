export const LOCAL_EMBEDDINGS_CATALOG_CONTRACT = {
  contract: "yomni.models.local-embeddings.catalog",
  apiVersion: 1,
} as const;
export const LOCAL_EMBEDDINGS_OPERATIONS_CONTRACT = {
  contract: "yomni.models.local-embeddings.operations",
  apiVersion: 1,
} as const;
export const LOCAL_EMBEDDINGS_INFERENCE_CONTRACT = {
  contract: "yomni.models.local-embeddings.inference",
  apiVersion: 1,
} as const;
export interface LocalEmbeddingModel {
  readonly id: string;
  readonly label: string;
  readonly dimension: number;
  readonly sizeBytes: number;
  readonly size: string;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly installing: boolean;
}
