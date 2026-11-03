import type { RunMetrics } from "@anypal/contracts";

/** Latest request occupancy. Cached input is already included in provider inputTokens. */
export function contextOccupancy(context: NonNullable<RunMetrics["context"]>) {
  const input = context.usage?.inputTokens ?? context.inputTokens;
  const output = context.usage?.outputTokens ?? context.outputTokens ?? 0;
  const total = input + output;
  return {
    input,
    output,
    total,
    estimated: context.usage === undefined,
    percent:
      context.inputBudget > 0
        ? Math.round((total / context.inputBudget) * 100)
        : 0,
  };
}
