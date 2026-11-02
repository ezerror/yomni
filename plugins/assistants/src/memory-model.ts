import type { ModelSelection } from "@anypal/contracts";
import type { BackgroundModelsClient } from "@anypal/plugin-sdk/background-models";
import type { AssistantMemorySettings } from "../shared/types";
import type { MemoryModelRequest } from "./octop-memory-worker";

/** Uses the same permission-gated background API available to any Node plugin. */
export async function completeMemoryModel(
  models:
    | Pick<BackgroundModelsClient, "listTextModels" | "complete">
    | undefined,
  fallback: ModelSelection | undefined,
  request: MemoryModelRequest,
  settings: AssistantMemorySettings,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  if (!models)
    throw new Error(
      "Configure an available memory model before extracting memories",
    );
  const available = await models.listTextModels();
  signal.throwIfAborted();
  const selection = settings.selection ?? fallback;
  const model = selection
    ? available.find(
        (entry) => entry.id === `${selection.profileId}/${selection.model}`,
      )
    : available[0];
  if (!model) throw new Error("Choose an available memory model in Settings");
  let reasoningEffort =
    selection?.reasoningEffort ?? model.defaultReasoningEffort;
  if (settings.thinking === "off")
    reasoningEffort = model.reasoningEfforts.includes("none")
      ? "none"
      : (model.reasoningEfforts[0] ?? model.defaultReasoningEffort);
  if (settings.thinking === "on")
    reasoningEffort = model.reasoningEfforts.includes("high")
      ? "high"
      : (model.reasoningEfforts.at(-1) ?? model.defaultReasoningEffort);
  const custom = Object.keys(settings.extraBody).length > 0;
  if (custom && !model.supportsExtraBody)
    throw new Error(
      "Custom memory parameters require an OpenAI-compatible API model",
    );
  const result = await models.complete(
    {
      modelId: model.id,
      prompt: request.prompt,
      ...(request.system ? { system: request.system } : {}),
      maxOutputTokens: settings.maxTokens || request.max_tokens || 2048,
      reasoningEffort,
      responseFormat: request.response_format ?? "text",
      ...(custom ? { extraBody: settings.extraBody } : {}),
      timeoutMs:
        (request.tier === "heavy"
          ? settings.heavyTimeoutSeconds || 300
          : settings.lightTimeoutSeconds || 120) * 1000,
    },
    signal,
  );
  signal.throwIfAborted();
  if (!result.text.trim())
    throw new Error(
      "The memory model returned no text; choose another model and retry",
    );
  return result.text;
}
