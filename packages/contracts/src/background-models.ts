export type {
  PluginBackgroundModel,
  PluginTextModel,
  PluginTextCompletionRequest,
  PluginTextCompletionResult,
} from "./plugin-models";
export type { ModelWorkerTransportLease } from "./model-background-transport";
export const BACKGROUND_MODEL_CATALOG_CONTRACT = {
  contract: "yomni.background-models.catalog",
  apiVersion: 1,
} as const;
export const BACKGROUND_MODEL_INFERENCE_CONTRACT = {
  contract: "yomni.background-models.inference",
  apiVersion: 1,
} as const;
export const BACKGROUND_MODEL_WORKERS_CONTRACT = {
  contract: "yomni.background-models.workers",
  apiVersion: 1,
  transport: "reference",
} as const;
