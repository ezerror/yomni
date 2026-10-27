import type { AgentContextMetrics } from "./agent-context-usage.js";
const count = (value: number | undefined) =>
  Number.isFinite(value) ? Math.max(0, value ?? 0) : 0;
/** Cache and reasoning are subsets, never additional context occupancy. */
export function contextUsageSummary(context: AgentContextMetrics) {
  const input = count(context.usage?.inputTokens ?? context.inputTokens);
  const output = count(context.usage?.outputTokens ?? context.outputTokens);
  const total = input + output;
  const budget = count(context.inputBudget);
  return {
    input,
    output,
    total,
    budget,
    estimated: !context.usage,
    percent: budget > 0 ? Math.round((total / budget) * 100) : 0,
    remaining: Math.max(0, budget - total),
    overBudget: budget > 0 ? Math.max(0, total - budget) : 0,
    cache:
      context.usage?.cacheReadTokens === undefined
        ? undefined
        : Math.min(input, count(context.usage.cacheReadTokens)),
  };
}
