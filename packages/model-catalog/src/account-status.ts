import type { ModelAccountStatus, ModelQuotaWindow } from "@yomni/contracts";

const record = (raw: unknown): Record<string, any> =>
  raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, any>)
    : {};
const text = (raw: unknown) =>
  typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
const number = (raw: unknown) =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
function window(
  raw: unknown,
  id: string,
  native: boolean,
  now: number,
): ModelQuotaWindow[] {
  const value = record(raw);
  const used = number(
    native ? value.usedPercent : (value.used_percent ?? value.utilization),
  );
  if (used === undefined) return [];
  const seconds = number(value.limit_window_seconds);
  const minutes = native
    ? number(value.windowDurationMins ?? value.windowMinutes)
    : seconds
      ? seconds / 60
      : id === "five_hour"
        ? 300
        : id === "seven_day"
          ? 10080
          : undefined;
  const reset = value.resetsAt ?? value.reset_at ?? value.resets_at;
  const parsedReset =
    typeof reset === "number" && Number.isFinite(reset)
      ? reset * 1000
      : typeof reset === "string"
        ? Date.parse(reset)
        : undefined;
  const after = number(value.reset_after_seconds);
  const resetsAt =
    parsedReset ?? (after !== undefined ? now + after * 1000 : undefined);
  return [
    {
      id,
      remainingPercent: Math.max(0, Math.min(100, 100 - used)),
      ...(minutes && minutes > 0 ? { minutes } : {}),
      ...(resetsAt && Number.isFinite(resetsAt) ? { resetsAt } : {}),
    },
  ];
}
const windows = (pool: Record<string, any>, native: boolean, now: number) => [
  ...window(
    native ? pool.primary : pool.primary_window,
    "primary",
    native,
    now,
  ),
  ...window(
    native ? pool.secondary : pool.secondary_window,
    "secondary",
    native,
    now,
  ),
];
function credits(raw: unknown): ModelAccountStatus["credits"] {
  const value = record(raw);
  const balance =
    text(value.balance) ??
    (number(value.balance) !== undefined ? String(value.balance) : undefined);
  const unlimited =
    typeof value.unlimited === "boolean" ? value.unlimited : undefined;
  const hasCredits =
    typeof (value.hasCredits ?? value.has_credits) === "boolean"
      ? (value.hasCredits ?? value.has_credits)
      : undefined;
  return balance !== undefined ||
    unlimited !== undefined ||
    hasCredits !== undefined
    ? {
        ...(balance !== undefined ? { balance } : {}),
        ...(unlimited !== undefined ? { unlimited } : {}),
        ...(hasCredits !== undefined ? { hasCredits } : {}),
      }
    : undefined;
}

/** Codex app-server: never turn a model-specific pool into the account total. */
export function codexAccountStatus(
  accountRaw: unknown,
  quotaRaw: unknown,
  now = Date.now(),
): ModelAccountStatus {
  const account = record(record(accountRaw).account);
  const quota = record(quotaRaw);
  const root = record(quota.rateLimits);
  const byId = record(quota.rateLimitsByLimitId);
  const main =
    (root.primary || root.secondary || root.credits) &&
    (!root.limitId || root.limitId === "codex")
      ? root
      : record(byId.codex);
  const pools = Object.entries(byId).flatMap(([id, raw]) =>
    id === "codex"
      ? []
      : [
          {
            id,
            ...(text(record(raw).limitName)
              ? { label: text(record(raw).limitName)! }
              : {}),
            windows: windows(record(raw), true, now),
          },
        ],
  );
  if (
    root.limitId &&
    root.limitId !== "codex" &&
    !pools.some((pool) => pool.id === root.limitId)
  )
    pools.push({
      id: root.limitId,
      ...(text(root.limitName) ? { label: root.limitName } : {}),
      windows: windows(root, true, now),
    });
  const identity = text(account.email);
  const plan =
    text(account.planDisplayName) ??
    text(account.planType) ??
    text(main.planType);
  const balance = credits(main.credits);
  const authenticated = Boolean(
    account.type || record(accountRaw).requiresOpenaiAuth === false,
  );
  return {
    state: authenticated
      ? Object.keys(quota).length
        ? "ready"
        : "unavailable"
      : "signed-out",
    observedAt: now,
    ...(identity ? { identity } : {}),
    ...(account.type === "chatgpt" ? { product: "ChatGPT" } : {}),
    ...(plan ? { plan } : {}),
    windows: windows(main, true, now),
    ...(pools.length ? { pools } : {}),
    ...(balance ? { credits: balance } : {}),
  };
}

export function openAiAccountStatus(
  raw: unknown,
  now = Date.now(),
): ModelAccountStatus {
  const value = record(raw);
  const plan = text(value.plan_type);
  const balance = credits(value.credits);
  const periods = windows(record(value.rate_limit), false, now);
  const pools = Array.isArray(value.additional_rate_limits)
    ? value.additional_rate_limits.flatMap((raw, index) => {
        const pool = record(raw),
          label = text(pool.limit_name) ?? text(pool.metered_feature);
        return [
          {
            id: text(pool.metered_feature) ?? String(index),
            ...(label ? { label } : {}),
            windows: windows(record(pool.rate_limit), false, now),
          },
        ];
      })
    : [];
  return {
    observedAt: now,
    state:
      periods.length || plan || balance || pools.length
        ? "ready"
        : "unavailable",
    product: "ChatGPT",
    ...(plan ? { plan } : {}),
    windows: periods,
    ...(balance ? { credits: balance } : {}),
    ...(pools.length ? { pools } : {}),
  };
}

export function anthropicAccountStatus(
  raw: unknown,
  now = Date.now(),
): ModelAccountStatus {
  const value = record(raw);
  const periods = [
    ...window(value.five_hour, "five_hour", false, now),
    ...window(value.seven_day, "seven_day", false, now),
  ];
  const pools = Object.entries(value).flatMap(([id, raw]) =>
    id.startsWith("seven_day_")
      ? [
          {
            id,
            label: id.slice(10).replaceAll("_", " "),
            windows: window(raw, "seven_day", false, now),
          },
        ]
      : [],
  );
  return {
    observedAt: now,
    state: periods.length || pools.length ? "ready" : "unavailable",
    product: "Claude",
    windows: periods,
    ...(pools.length ? { pools } : {}),
  };
}
