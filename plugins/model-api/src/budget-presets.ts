import type { ModelRuntimeBudget } from "@anypal/contracts/model-profiles";

// Verified 2026-09-13. Exact provider/model matches only; never guess relay limits.
// https://api-docs.deepseek.com/quick_start/pricing/
// https://api-docs.deepseek.com/news/news250821/ (legacy aliases)
// https://developers.openai.com/api/docs/models/gpt-4.1
export function modelBudgetPreset(
  baseUrl: string,
  model: string,
): ModelRuntimeBudget | undefined {
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return undefined;
  }
  if (host === "api.deepseek.com") {
    if (
      [
        "deepseek-flash",
        "deepseek-v4-pro",
        "deepseek-v4-flash",
        "deepseek-v4-flash-vision-exp",
      ].includes(model)
    )
      return { contextWindowTokens: 1_000_000, maxOutputTokens: 32768 };
    if (["deepseek-chat", "deepseek-reasoner"].includes(model))
      return {
        contextWindowTokens: 128000,
        maxOutputTokens: model === "deepseek-chat" ? 8192 : 32768,
      };
  }
  if (
    host === "api.openai.com" &&
    ["gpt-4.1", "gpt-4.1-mini", "gpt-4.1-nano"].includes(model)
  )
    return { contextWindowTokens: 1047576, maxOutputTokens: 32768 };
  return undefined;
}
