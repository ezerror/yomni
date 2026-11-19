import { z } from "zod";
import type { ConnectionInspection } from "@yomni/contracts";
const windowSchema = z.object({
  windowDurationMins: z.number().int().positive(),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.number().int().positive().nullish(),
});
const poolSchema = z.object({
  limitId: z.string().nullish(),
  limitName: z.string().nullish(),
  primary: z.unknown(),
  secondary: z.unknown(),
  credits: z
    .object({
      balance: z.string().max(64).nullish(),
      unlimited: z.boolean().optional(),
    })
    .nullish(),
});
const limitsSchema = z.object({
  rateLimits: z.unknown(),
  rateLimitsByLimitId: z.record(z.unknown()).nullish(),
  rateLimitResetCredits: z
    .object({ availableCount: z.number().int().nonnegative() })
    .nullish(),
});
function windows(pool: z.infer<typeof poolSchema>) {
  return [pool.primary, pool.secondary].flatMap((raw) => {
    const parsed = windowSchema.safeParse(raw);
    if (!parsed.success) return [];
    const window = parsed.data;
    return [
      {
        minutes: window.windowDurationMins,
        remainingPercent: 100 - window.usedPercent,
        ...(window.resetsAt ? { resetsAt: window.resetsAt * 1000 } : {}),
      },
    ];
  });
}
/** Account-wide and model-specific pools remain separate, including map-only replies. */
export function codexQuota(
  raw: unknown,
  observedAt = Date.now(),
): ConnectionInspection["quota"] {
  const parsed = limitsSchema.safeParse(raw);
  if (!parsed.success) return;
  const root = poolSchema.safeParse(parsed.data.rateLimits);
  const pools = Object.entries(parsed.data.rateLimitsByLimitId ?? {}).flatMap(
    ([id, value]) => {
      const pool = poolSchema.safeParse(value);
      return pool.success ? [{ id, pool: pool.data }] : [];
    },
  );
  const main =
    root.success && (!root.data.limitId || root.data.limitId === "codex")
      ? root.data
      : pools.find((pool) => pool.id === "codex")?.pool;
  const buckets = pools.map(({ id, pool }) => ({
    id,
    ...(pool.limitName ? { label: pool.limitName } : {}),
    windows: windows(pool),
  }));
  if (
    root.success &&
    root.data.limitId &&
    root.data.limitId !== "codex" &&
    !buckets.some((bucket) => bucket.id === root.data.limitId)
  )
    buckets.push({
      id: root.data.limitId,
      ...(root.data.limitName ? { label: root.data.limitName } : {}),
      windows: windows(root.data),
    });
  const accountWindows = main ? windows(main) : [];
  const balance = main?.credits?.unlimited ? undefined : main?.credits?.balance;
  const reset = parsed.data.rateLimitResetCredits;
  if (!accountWindows.length && !buckets.length && balance == null && !reset)
    return;
  return {
    observedAt,
    windows: accountWindows,
    ...(balance != null ? { balance } : {}),
    ...(reset ? { resetCredits: reset.availableCount } : {}),
    ...(buckets.length ? { buckets } : {}),
  };
}
