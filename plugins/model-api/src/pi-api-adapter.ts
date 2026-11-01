import type { Api, Model } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type { ModelAdapter } from "./types";
import type { ReasoningEffort } from "@anypal/contracts/model-profiles";
import { completionEndpoint } from "./endpoint";
import { PiModelAdapter, type PiStreamSource } from "./pi-model-adapter";

export interface PiApiOptions {
  readonly protocol?: "openai-chat" | "anthropic-messages";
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

/** Describe a configured API connection without replacing PAL's model catalog. */
export function piApiModel(options: PiApiOptions): Model<Api> {
  const anthropic = options.protocol === "anthropic-messages";
  const known = anthropic
    ? anthropicProvider()
        .getModels()
        .find((model) => model.id === options.model)
    : undefined;
  const deepseek =
    options.providerId === "deepseek" ||
    new URL(options.baseUrl).hostname === "api.deepseek.com" ||
    /(?:^|\/)deepseek[-/]/i.test(options.model);
  const endpoint = completionEndpoint(
    options.baseUrl,
    anthropic ? "anthropic-messages" : "openai-chat",
  );
  return {
    id: options.model,
    name: options.model,
    api: anthropic ? "anthropic-messages" : "openai-completions",
    provider: anthropic
      ? "anthropic"
      : deepseek
        ? "deepseek"
        : (options.providerId ?? "pal-api"),
    baseUrl: anthropic
      ? endpoint.replace(/\/v1\/messages$/, "").replace(/\/messages$/, "")
      : endpoint.replace(/\/chat\/completions$/, ""),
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

export function createApiModelAdapter(options: PiApiOptions): ModelAdapter {
  const model = piApiModel(options);
  // Import protocol implementations lazily; account providers retain their auth collection.
  const source: PiStreamSource = {
    async *streamSimple(_model, context, streamOptions) {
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
      apiKey: options.apiKey || "pal-no-key",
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
          "system",
        ])
          delete extra[key];
        return { ...payload, ...extra };
      },
    },
    completionEndpoint(options.baseUrl, options.protocol ?? "openai-chat"),
  );
}
