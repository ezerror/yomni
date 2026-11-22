import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelAdapter } from "@yomni/model-transport";
import type {
  ModelProtocol,
  ReasoningEffort,
} from "@yomni/contracts/model-profiles";
import { completionEndpoint } from "./endpoint";
import { PiModelAdapter, type PiStreamSource } from "@yomni/model-transport";

export interface PiApiOptions {
  readonly protocol?: ModelProtocol;
  readonly providerId?: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly reasoningSupported?: boolean;
  readonly supportsReasoningToggle?: boolean;
  readonly maxOutputTokens?: number;
  readonly contextWindow?: number;
  readonly promptCaching?: boolean;
  readonly extraBody?: Readonly<Record<string, unknown>>;
}

/** Describe a configured API connection without replacing Yomni's model catalog. */
export function piApiModel(
  options: PiApiOptions,
  known?: Model<Api>,
): Model<Api> {
  const anthropic = options.protocol === "anthropic-messages";
  const responses = options.protocol === "openai-responses";
  const deepseek =
    options.providerId === "deepseek" ||
    new URL(options.baseUrl).hostname === "api.deepseek.com" ||
    /(?:^|\/)deepseek[-/]/i.test(options.model);
  const endpoint = completionEndpoint(
    options.baseUrl,
    options.protocol ?? "openai-chat",
  );
  return {
    id: options.model,
    name: options.model,
    api: anthropic
      ? "anthropic-messages"
      : responses
        ? "openai-responses"
        : "openai-completions",
    provider: anthropic
      ? "anthropic"
      : deepseek
        ? "deepseek"
        : (options.providerId ?? "yomni-api"),
    baseUrl: anthropic
      ? endpoint.replace(/\/v1\/messages$/, "").replace(/\/messages$/, "")
      : endpoint.replace(/\/(?:chat\/completions|responses)$/i, ""),
    reasoning:
      options.reasoningSupported ??
      (deepseek ||
        options.reasoningEffort !== "none" ||
        !!options.supportsReasoningToggle),
    input: ["text", "image"],
    contextWindow: options.contextWindow ?? 0,
    maxTokens: options.maxOutputTokens ?? 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    thinkingLevelMap: {
      off: options.supportsReasoningToggle === false ? null : "none",
      minimal: "minimal",
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: "max",
    },
    ...(anthropic
      ? { compat: known?.compat ?? { forceAdaptiveThinking: true } }
      : responses
        ? {}
        : {
            compat: {
              supportsDeveloperRole: false,
              supportsStore: false,
              maxTokensField: "max_tokens" as const,
              ...(deepseek
                ? {
                    thinkingFormat: "deepseek" as const,
                    requiresReasoningContentOnAssistantMessages: true,
                  }
                : {}),
            },
          }),
  };
}

export async function createApiModelAdapter(
  options: PiApiOptions,
): Promise<ModelAdapter> {
  // pi-ai exports ESM import conditions only. Keep these imports native in CJS plugin archives.
  const known =
    options.protocol === "anthropic-messages"
      ? (await import("@earendil-works/pi-ai/providers/anthropic"))
          .anthropicProvider()
          .getModels()
          .find((model) => model.id === options.model)
      : undefined;
  const model = piApiModel(options, known);
  // Import protocol implementations lazily; account providers retain their auth collection.
  const source: PiStreamSource = {
    async *streamSimple(_model, context, streamOptions) {
      const { normalizeContext } = await import(
        "@earendil-works/pi-ai/utils/transcript"
      );
      if (model.api === "anthropic-messages") {
        const api = await import(
          "@earendil-works/pi-ai/api/anthropic-messages"
        );
        yield* streamOptions.reasoning === undefined
          ? api.stream(
              model as Model<"anthropic-messages">,
              normalizeContext(context),
              {
                ...streamOptions,
                ...(options.reasoningEffort === "none"
                  ? { thinkingEnabled: false }
                  : {}),
              },
            )
          : api.streamSimple(
              model as Model<"anthropic-messages">,
              normalizeContext(context),
              streamOptions,
            );
      } else if (model.api === "openai-responses") {
        const api = await import("@earendil-works/pi-ai/api/openai-responses");
        yield* api.streamSimple(
          model as Model<"openai-responses">,
          normalizeContext(context),
          streamOptions,
        );
      } else {
        const api = await import(
          "@earendil-works/pi-ai/api/openai-completions"
        );
        yield* api.stream(
          model as Model<"openai-completions">,
          normalizeContext(context),
          {
            ...streamOptions,
            ...(streamOptions.reasoning === undefined
              ? {}
              : { reasoningEffort: streamOptions.reasoning }),
          },
        );
      }
    },
  };
  return new PiModelAdapter(
    source,
    model,
    options.reasoningEffort,
    {
      apiKey: options.apiKey || "yomni-no-key",
      headers: {
        ...(options.apiKey ? {} : { Authorization: null, "x-api-key": null }),
        ...options.headers,
      },
      cacheRetention: options.promptCaching ? "short" : "none",
      ...(options.maxOutputTokens === undefined
        ? {}
        : { maxTokens: options.maxOutputTokens }),
      onPayload(raw) {
        const payload = raw as Record<string, unknown>;
        // Background callers can add sampling controls, never replace the host transcript.
        const extra = { ...options.extraBody };
        for (const key of [
          "model",
          "messages",
          "tools",
          "stream",
          "max_tokens",
          "max_completion_tokens",
          "max_output_tokens",
          "instructions",
          "input",
          "previous_response_id",
          "system",
        ])
          delete extra[key];
        return { ...payload, ...extra };
      },
    },
    completionEndpoint(options.baseUrl, options.protocol ?? "openai-chat"),
  );
}
