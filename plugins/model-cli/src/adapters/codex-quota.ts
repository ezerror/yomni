import { z } from "zod";
import type { ConnectionInspection } from "@yomni/contracts";

const windowSchema = z.object({
  windowDurationMins: z.number().int().positive(),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.number().int().positive().nullish(),
});
const limitsSchema = z.object({
  rateLimits: z.object({
    primary: z.unknown(),
    secondary: z.unknown(),
    credits: z
      .object({
        balance: z.string().max(64).nullish(),
        hasCredits: z.boolean().optional(),
        unlimited: z.boolean().optional(),
      })
      .nullish(),
  }),
  rateLimitResetCredits: z
    .object({ availableCount: z.number().int().nonnegative() })
    .nullish(),
});

export function codexQuota(
  raw: unknown,
  observedAt = Date.now(),
): ConnectionInspection["quota"] {
  const parsed = limitsSchema.safeParse(raw);
  if (!parsed.success) return;
  const { rateLimits, rateLimitResetCredits } = parsed.data;
  const windows = [rateLimits.primary, rateLimits.secondary].flatMap(
    (rawWindow) => {
      const window = windowSchema.safeParse(rawWindow);
      if (!window.success) return [];
      const { windowDurationMins, usedPercent, resetsAt } = window.data;
      return [
        {
          minutes: windowDurationMins,
          remainingPercent: 100 - usedPercent,
          ...(resetsAt ? { resetsAt: resetsAt * 1000 } : {}),
        },
      ];
    },
  );
  const balance = rateLimits.credits?.unlimited
    ? undefined
    : rateLimits.credits?.balance;
  if (!windows.length && balance == null && !rateLimitResetCredits) return;
  return {
    observedAt,
    windows,
    ...(balance != null ? { balance } : {}),
    ...(rateLimitResetCredits
      ? { resetCredits: rateLimitResetCredits.availableCount }
      : {}),
  };
}
