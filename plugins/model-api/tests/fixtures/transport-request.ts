import type { ModelAdapter, ModelRequest } from "@anypal/model-transport";
import { streamModelInference } from "@anypal/model-transport";
import { modelInferenceAdapter } from "@anypal/agent-host";
import type { ServiceHandle } from "@anypal/contracts/plugin";
import type { ModelInferenceRequest } from "@anypal/contracts/model-inference";

/** Direct protocol tests grant a bounded allowance; registry tests exercise pull checkpoints. */
export function transportRequest(
  input: Partial<ModelRequest> = {},
): ModelRequest {
  let remaining = 5;
  return {
    profileId: "fixture",
    model: "fixture",
    reasoningEffort: "none",
    messages: [],
    tools: [],
    signal: new AbortController().signal,
    recovery: { request: async () => remaining-- > 0 },
    ...input,
  };
}

/** Agent integration crosses the actual DTO/retry/error bridge instead of treating two request types as one. */
export function agentModel(adapter: ModelAdapter) {
  const handle: ServiceHandle = {
    apiVersion: 1,
    async call() {
      throw new Error("Use the stream");
    },
    async *subscribe() {},
    async *stream(_method, raw, scope) {
      if (!scope?.signal) throw new Error("Missing request signal");
      yield* streamModelInference(
        adapter,
        raw as ModelInferenceRequest,
        scope.signal,
      );
    },
  };
  return modelInferenceAdapter(handle, {
    profileId: "fixture",
    model: "fixture",
    reasoningEffort: "none",
  });
}
