import type { TokenUsage } from "@yomni/contracts";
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

/** last is one response. The cumulative thread total deduplicates repeated updates. */
export class CodexTurnUsage {
  value: TokenUsage | undefined;
  private previousTotal: TokenUsage | undefined;

  accept(update: { last?: unknown; total?: unknown } | undefined): void {
    const last = codexUsage(update?.last);
    const total = codexUsage(update?.total);
    const previous = this.previousTotal;
    this.previousTotal = total ?? previous;
    if (!last) return;
    const difference = (current = 0, before = 0, fallback = 0) =>
      current >= before ? current - before : fallback;
    const count = (key: keyof TokenUsage) => {
      if (last[key] === undefined && total?.[key] === undefined)
        return undefined;
      const increment =
        previous && total
          ? difference(total[key], previous[key], last[key])
          : (last[key] ?? 0);
      return (this.value?.[key] ?? 0) + increment;
    };
    const cacheReadTokens = count("cacheReadTokens");
    const reasoningTokens = count("reasoningTokens");
    this.value = {
      inputTokens: count("inputTokens") ?? 0,
      outputTokens: count("outputTokens") ?? 0,
      ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
      ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
    };
  }
}
