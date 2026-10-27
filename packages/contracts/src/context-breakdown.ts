/** Display attribution only. Never grants execution authority or enters model input. */
export const CONTEXT_CATEGORIES = [
  "system",
  "project",
  "tools",
  "agents",
  "user",
  "assistant",
  "tool-results",
  "injected",
  "mcp",
  "skills",
  "other",
] as const;
export type ContextCategory = (typeof CONTEXT_CATEGORIES)[number];
export interface ContextBreakdown {
  /** Counts use the executor's tokenizer probe, not the provider's tokenizer. */
  readonly estimatedTokens: number;
  readonly parts: readonly {
    readonly category: ContextCategory;
    readonly tokens: number;
  }[];
}

/** Largest-remainder allocation closes exactly, including tiny/zero buckets. */
export function apportionContextTokens(
  weights: readonly number[],
  target: number,
): number[] {
  const clean = weights.map((value) =>
    Number.isFinite(value) ? Math.max(0, value) : 0,
  );
  const total = clean.reduce((sum, value) => sum + value, 0);
  const count = Number.isFinite(target) ? Math.max(0, Math.round(target)) : 0;
  if (!total) return clean.map(() => 0);
  const scaled = clean.map((value) => (value / total) * count);
  const result = scaled.map(Math.floor);
  const order = scaled
    .map((value, index) => ({ index, remainder: value - result[index]! }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const remaining = count - result.reduce((sum, value) => sum + value, 0);
  for (let i = 0; i < remaining; i++) result[order[i % order.length]!.index]!++;
  return result;
}
