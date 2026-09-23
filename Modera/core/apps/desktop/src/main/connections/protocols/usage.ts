import type { TokenUsage } from "@modera/contracts";
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
export function claudeUsage(value: any): TokenUsage | undefined {
  if (!count(value?.input_tokens) || !count(value?.output_tokens)) return;
  const cacheReadTokens = count(value.cache_read_input_tokens)
    ? value.cache_read_input_tokens
    : 0;
  const cacheWriteTokens = count(value.cache_creation_input_tokens)
    ? value.cache_creation_input_tokens
    : 0;
  return {
    inputTokens: value.input_tokens + cacheReadTokens + cacheWriteTokens,
    outputTokens: value.output_tokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
}
export function codexUsage(value: any): TokenUsage | undefined {
  if (!count(value?.inputTokens) || !count(value?.outputTokens)) return;
  return {
    inputTokens: value.inputTokens,
    outputTokens: value.outputTokens,
    ...(count(value.cachedInputTokens)
      ? { cacheReadTokens: value.cachedInputTokens }
      : {}),
    ...(count(value.reasoningOutputTokens)
      ? { reasoningTokens: value.reasoningOutputTokens }
      : {}),
  };
}
