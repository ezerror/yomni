import type { ModelAdapter, StartRunInput } from "@anypal/contracts";
import type { ResolvedModelProfile } from "../infrastructure/model-profile-repository";
import {
  resolveHeaderVariables,
  modelEfforts,
  resolveModelBudget,
} from "@anypal/model-catalog";
import { OpenAiChatAdapter } from "./openai-chat-adapter";
import { AnthropicMessagesAdapter } from "./anthropic-messages-adapter";

export function createModelAdapter(
  profile: ResolvedModelProfile,
  input: StartRunInput,
  overrides: { readonly extraBody?: Readonly<Record<string, unknown>> } = {},
): ModelAdapter {
  if (profile.connection?.kind === "agent")
    throw new Error(
      "External agents cannot be used for background model inference",
    );
  if (
    !modelEfforts(profile, input.selection.model).includes(
      input.selection.reasoningEffort,
    )
  )
    throw new Error("Selected reasoning level is disabled for this model");
  const { maxOutputTokens } = resolveModelBudget(
    profile,
    input.selection.model,
  );
  const options = {
    ...overrides,
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    headers: resolveHeaderVariables(profile.headers, input.sessionId),
    promptCaching: profile.promptCaching ?? false,
    baseUrl: profile.baseUrl,
    apiKey: profile.apiKey,
    model: input.selection.model,
    reasoningEffort: input.selection.reasoningEffort,
    ...(profile.modelCatalog?.[input.selection.model]
      ? {
          reasoningSupported:
            profile.modelCatalog[input.selection.model]!.reasoning,
          supportsReasoningToggle:
            profile.modelCatalog[input.selection.model]!
              .supportsReasoningToggle,
        }
      : {}),
  };
  return profile.protocol === "anthropic-messages"
    ? new AnthropicMessagesAdapter(options)
    : new OpenAiChatAdapter(options);
}
