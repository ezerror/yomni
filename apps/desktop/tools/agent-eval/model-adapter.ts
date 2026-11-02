import type { Model } from "@earendil-works/pi-ai";
import type { ServiceHandle } from "@anypal/contracts/plugin";
import type { ModelInferenceRequest } from "@anypal/contracts/model-inference";
import { modelInferenceAdapter } from "@anypal/agent-host";
import {
  PiModelAdapter,
  streamModelInference,
  type PiStreamSource,
} from "@anypal/model-transport";

/** A fixed protocol benchmark, independent of the application data owners. The key stays in memory. */
export function evaluationModelAdapter(
  apiKey: string,
  maxOutputTokens: number,
) {
  const model: Model<"openai-completions"> = {
    id: "deepseek-chat",
    name: "deepseek-chat",
    provider: "deepseek",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 0,
    maxTokens: maxOutputTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    thinkingLevelMap: { off: "none" },
    compat: {
      supportsDeveloperRole: false,
      supportsStore: false,
      maxTokensField: "max_tokens",
      thinkingFormat: "deepseek",
      requiresReasoningContentOnAssistantMessages: true,
    },
  };
  const source: PiStreamSource = {
    async *streamSimple(_model, context, options) {
      const { stream } = await import(
        "@earendil-works/pi-ai/api/openai-completions"
      );
      const { normalizeContext } = await import(
        "@earendil-works/pi-ai/utils/transcript"
      );
      yield* stream(model, normalizeContext(context), {
        ...options,
        ...(options.reasoning === undefined
          ? {}
          : { reasoningEffort: options.reasoning }),
      });
    },
  };
  const adapter = new PiModelAdapter(source, model, "none", {
    apiKey,
    maxTokens: maxOutputTokens,
    cacheRetention: "none",
    maxRetries: 0,
  });
  const handle: ServiceHandle = {
    apiVersion: 1,
    async call() {
      throw new Error("The evaluation uses a streaming protocol");
    },
    async *subscribe() {
      throw new Error("The evaluation has no subscriptions");
    },
    async *stream(_method, input, scope) {
      if (!scope?.signal)
        throw new Error("Evaluation cancellation signal is required");
      yield* streamModelInference(
        adapter,
        input as ModelInferenceRequest,
        scope.signal,
      );
    },
  };
  return modelInferenceAdapter(handle, {
    profileId: "evaluation",
    model: model.id,
    reasoningEffort: "none",
  });
}
