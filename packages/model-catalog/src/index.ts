import type { ModelProtocol } from "@yomni/contracts";
export * from "./catalog-parser";
export * from "./model-configuration";
export * from "./account-status";
export * from "./catalog-budget";
export { resolveModelBudget, validateModelBudget } from "./runtime-budget";
export { modelBudgetPreset } from "./budget-presets";

export * from "./provider-presets";
export * from "./model-purpose";
export * from "./harness-routes";
export * from "./picker-engines";
export * from "./model-lifecycle";
export function completionEndpoint(
  baseUrl: string,
  protocol: ModelProtocol,
): string {
  const value = baseUrl.trim().replace(/\/+$/, "");
  if (protocol === "openai-responses")
    return /\/responses$/i.test(value) ? value : `${value}/responses`;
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
  if (/\/(chat\/completions|messages|responses)$/i.test(value))
    return value.replace(/\/(chat\/completions|messages|responses)$/i, "/models");
  if (/\/v1(beta)?$/i.test(value)) return `${value}/models`;
  return protocol === "anthropic-messages"
    ? `${value}/v1/models`
    : `${value}/models`;
}

export { resolveHeaderVariables } from "./header-variables";
