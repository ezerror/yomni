import type { ModelAdapter } from "@anypal/contracts/agent";
import type {
  ModelSelection,
  ModelProviderReference,
} from "@anypal/contracts/model-profiles";
import type {
  ServiceHandle,
  ServiceContract,
  ServiceBinding,
} from "@anypal/contracts/plugin";
import { MODEL_INFERENCE_CONTRACT } from "@anypal/contracts/model-inference";
import {
  modelInferenceAdapter,
  type ModelInferenceClientOptions,
} from "@anypal/plugin-sdk/model-inference";
export {
  modelInferenceAdapter,
  modelInferenceError,
} from "@anypal/plugin-sdk/model-inference";
export type { ModelInferenceClientOptions } from "@anypal/plugin-sdk/model-inference";

/** Transitional host connection. Workflow plugins use an ordinary declared handle instead. */
export function connectModelInference(
  registry: {
    hostHandle(
      binding: ServiceBinding,
      requirement: ServiceContract,
    ): ServiceHandle;
  },
  provider: ModelProviderReference,
  selection: ModelSelection,
  options?: ModelInferenceClientOptions,
): ModelAdapter {
  if (
    provider.kind !== "api" ||
    !provider.service.id.startsWith(`${provider.owner}.`) ||
    provider.service.contract !== MODEL_INFERENCE_CONTRACT.contract ||
    provider.service.apiVersion !== MODEL_INFERENCE_CONTRACT.apiVersion ||
    (provider.service.transport ?? "clone") !== "clone"
  )
    throw new Error(
      "Model provider does not offer the required inference contract",
    );
  const handle = registry.hostHandle(
    { provider: provider.owner, service: provider.service.id },
    MODEL_INFERENCE_CONTRACT,
  );
  return modelInferenceAdapter(handle, selection, options);
}
