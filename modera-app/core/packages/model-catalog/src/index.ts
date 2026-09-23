import type { ModelProtocol } from "@modera/contracts";
export * from "./catalog-parser";
export * from "./model-configuration";
export * from "./catalog-budget";
export { resolveModelBudget, validateModelBudget } from "./runtime-budget";
export { modelBudgetPreset } from "./budget-presets";

export * from "./provider-presets";
export function completionEndpoint(
  baseUrl: string,
  protocol: ModelProtocol,
): string {
  const value = baseUrl.trim().replace(/\/+$/, "");
  if (protocol === "anthropic-messages") {
    if (/\/messages$/i.test(value)) return value;
    return /\/v1$/i.test(value) ? `${value}/messages` : `${value}/v1/messages`;
  }
  return /\/chat\/completions$/i.test(value)
    ? value
    : `${value}/chat/completions`;
}

export function modelsEndpoint(
  baseUrl: string,
  protocol: ModelProtocol,
): string {
  const value = baseUrl.trim().replace(/\/+$/, "");
  if (/\/(chat\/completions|messages)$/i.test(value))
    return value.replace(/\/(chat\/completions|messages)$/i, "/models");
  if (/\/v1(beta)?$/i.test(value)) return `${value}/models`;
  return protocol === "anthropic-messages"
    ? `${value}/v1/models`
    : `${value}/models`;
}

const NON_CHAT_MODEL =
  /(embedding|rerank|tts|whisper|speech[-_]?to|dall-?e|image[-_]?(edit|gen)|text[-_]to[-_]?(video|speech)|ocr|moderation)/i;

export function mergeChatModels(
  ...lists: readonly (readonly string[])[]
): readonly string[] {
  const seen = new Set<string>();
  return lists
    .flatMap((list) => list)
    .filter((model) => {
      const value = model.trim();
      if (!value || NON_CHAT_MODEL.test(value) || seen.has(value)) return false;
      seen.add(value);
      return true;
    });
}

export { resolveHeaderVariables } from "./header-variables";
