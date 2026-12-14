import { prices } from "./prices";
import type { UsageRecord } from "./statistics";

export interface Rates {
  input: number;
  output: number;
  read: number;
  write: number;
}

const catalog = new Map<string, Rates>();
for (const [vendor, id, input, output, read, write] of prices) {
  const rates = { input, output, read, write };
  catalog.set(id, rates);
  catalog.set(vendor + "/" + id, rates);
  if (vendor === "openai") catalog.set("openai-codex/" + id, rates);
}

export function referenceRates(model: string) {
  const id = model.trim().toLowerCase();
  return (
    catalog.get(id) ??
    catalog.get(id.replace(/-(?:20\d{2}-\d{2}-\d{2}|20\d{6})$/, ""))
  );
}

export interface Valuation {
  usd: number;
  priced: number;
  unpriced: number;
}

export const emptyValue = (): Valuation => ({ usd: 0, priced: 0, unpriced: 0 });

// Runs can include multiple API calls. Applying a long-context threshold to a
// whole run would systematically overcharge agents that make many small calls.
export function estimate(
  record: UsageRecord,
  rates = referenceRates(record.model),
) {
  const {
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: read = 0,
    cacheWriteTokens: write = 0,
  } = record;
  if (
    !rates ||
    ![input, output, read, write].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    read + write > input ||
    (read && !rates.read) ||
    (write && !rates.write)
  )
    return undefined;
  // Reasoning is already in output. Cache tokens replace ordinary input.
  return (
    ((input - read - write) * rates.input +
      read * rates.read +
      write * rates.write +
      output * rates.output) /
    1_000_000
  );
}

export function addValue(total: Valuation, usd: number | undefined) {
  if (usd === undefined) total.unpriced++;
  else {
    total.usd += usd;
    total.priced++;
  }
}
