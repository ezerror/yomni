import type { DiagnosticEvent } from "@yomni/contracts";

type Frame = Record<string, unknown>;
type Window = "session" | "weekly" | "credits";
type Limit = { window?: Window; resetsAt?: number };

function object(value: unknown): Frame | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Frame : undefined;
}

function future(value: number, now: number) {
  return value > now && value <= now + 31 * 86_400_000 ? Math.round(value) : undefined;
}

// Codex omits seconds. Wait until the named minute has elapsed, and
// discard calendar dates or wall times that Date silently normalized.
function localReset(text: string, now: number) {
  const match = /\btry again at (?:([a-z]{3}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([ap]m)\./i.exec(text);
  if (!match) return;
  const [, month, day, year, hour, minute, period] = match;
  if (Number(hour) < 1 || Number(hour) > 12 || Number(minute) > 59) return;
  const date = new Date(now);
  const m = month ? "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(month.toLowerCase()) : date.getMonth();
  const d = day ? Number(day) : date.getDate();
  const h = Number(hour) % 12 + (period!.toLowerCase() === "pm" ? 12 : 0);
  const at = new Date(year ? Number(year) : date.getFullYear(), m, d, h, Number(minute));
  if (at.getMonth() !== m || at.getDate() !== d || at.getHours() !== h || at.getMinutes() !== Number(minute)) return;
  return future(at.getTime() + 60_000, now);
}

/** One account snapshot per run. Never attach the original report or error to a diagnostic. */
export class CodexUsageLimits {
  private readonly report: Frame = {};

  constructor(private readonly now = Date.now, private readonly localClock = false) {}

  observe(kind: string, payload: unknown) {
    if (kind !== "notification:account/rateLimits/updated") return false;
    const patch = object(object(payload)?.rateLimits);
    if (patch && (patch.limitId == null || patch.limitId === "codex")) {
      for (const key of ["primary", "secondary", "planType", "rateLimitReachedType"])
        if (patch[key] !== undefined) this.report[key] = patch[key];
    }
    return true;
  }

  failure(payload: unknown) {
    const error = object(object(payload)?.error);
    const info = error?.codexErrorInfo;
    const variant = typeof info === "string" ? info : Object.keys(object(info) ?? {})[0];
    if (!error || variant !== "usageLimitExceeded") return null;
    const now = this.now();
    const monthly = this.report.planType === "free" || this.report.planType === "go";
    const live = ["primary", "secondary"].flatMap(key => {
      const entry = object(this.report[key]);
      if (!entry || typeof entry.usedPercent !== "number" || !Number.isFinite(entry.usedPercent)) return [];
      const at = typeof entry.resetsAt === "number" ? entry.resetsAt * 1000 : undefined;
      if (at !== undefined && at <= now) return [];
      const minutes = entry.windowDurationMins ?? (key === "secondary" ? 10080 : monthly ? 43200 : 300);
      const window: Window | undefined = typeof minutes !== "number" || !(minutes > 0 && minutes < 43200)
        ? undefined : minutes >= 10080 ? "weekly" : "session";
      return [{ window, used: entry.usedPercent, reset: at === undefined ? undefined : future(at, now) }];
    });
    // A report can predate the request that exhausted the window.
    const peak = Math.max(...live.map(item => item.used));
    const exhausted = live.filter(item => item.used >= Math.max(90, Math.min(100, peak)));
    const type = this.report.rateLimitReachedType;
    const window = typeof type === "string" && type.endsWith("credits_depleted") ? "credits" :
      exhausted.length === 1 ? exhausted[0]?.window : undefined;
    const resets = exhausted.flatMap(item => item.reset === undefined ? [] : [item.reset]);
    const resetsAt = resets.length && resets.length === exhausted.length ? Math.max(...resets) :
      this.localClock ? localReset([error.message, error.additionalDetails].filter(v => typeof v === "string").join("\n"), now)
        : undefined;
    const usageLimit: Limit = { ...(window && {window}), ...(resetsAt && {resetsAt}) };
    return { kind: "usageLimitReached" as const, usageLimit };
  }

  diagnostic(payload: unknown): DiagnosticEvent | undefined {
    const limit = this.failure(payload)?.usageLimit;
    if (!limit) return;
    const durationMs = (limit.resetsAt ?? 0) - this.now();
    return { level: "error", operation: "cli.codex.quota" + (limit.window ? "." + limit.window : ""),
      code: "MODEL_CONNECTION_RATE_LIMIT", ...(durationMs > 0 && { durationMs }) };
  }
}
