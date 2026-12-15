import type { DiagnosticEvent } from "@yomni/contracts";

type Window = "session" | "weekly" | "weeklyModel" | "credits";
type Limit = { window?: Window; resetsAt?: number };
type Evidence = { cause: "quota" | "other" | "untyped" };
type Frame = Record<string, unknown>;
const windows = new Map<string, Window>([
  ["five_hour", "session"], ["seven_day", "weekly"], ["seven_day_opus", "weeklyModel"],
  ["seven_day_sonnet", "weeklyModel"], ["seven_day_overage_included", "weeklyModel"], ["overage", "credits"],
]);

function reset(at: number, now: number): Limit {
  return at > now && at <= now + 31 * 86_400_000 ? { resetsAt: Math.round(at) } : {};
}

/** Convert the provider's wall clock in its named zone. Re-evaluate the
 * offset on the target day, and discard nonexistent local times. */
function clockReset(text: string, now: number): Limit {
  const match = /\bresets\s+(?:([a-z]{3}) (\d{1,2}), (?:([0-9]{4}), )?)?(\d{1,2})(?::(\d\d))?\s*(am|pm)\b(?:\s*\(([^)]+)\))?/i.exec(text);
  if (!match) return {};
  const [, month, day, year, hour, minute = "0", period, zone] = match;
  if (Number(hour) < 1 || Number(hour) > 12 || +minute > 59) return {};
  try {
    const format = new Intl.DateTimeFormat("en-US", {
      ...(zone ? { timeZone: zone } : {}), hourCycle: "h23", year: "numeric",
      month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    });
    const wall = (time: number) => {
      const p = Object.fromEntries(format.formatToParts(time).map(part => [part.type, Number(part.value)]));
      return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!);
    };
    const local = new Date(wall(now));
    const index = month ? "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(month.toLowerCase())
      : local.getUTCMonth();
    if (index < 0) return {};
    let target = Date.UTC(year ? +year : local.getUTCFullYear(), index, day ? +day : local.getUTCDate(),
      Number(hour) % 12 + (period?.toLowerCase() === "pm" ? 12 : 0), +minute);
    if (month && new Date(target).getUTCMonth() !== index) return {};
    if (!month && target <= local.getTime()) target += 86_400_000;
    let at = target;
    for (let i = 0; i < 3; i++) {
      const diff = target - wall(at);
      if (!diff) return reset(at, now);
      at += diff;
    }
  } catch { /* Invalid time zone: report the limit without a guessed reset. */ }
  return {};
}

function limitLine(text: string, now: number): Limit | undefined {
  const epoch = /^Claude AI usage limit reached\|(\d{9,11})$/i.exec(text.trim());
  if (epoch) return reset(Number(epoch[1]) * 1000, now);
  const hit = /^you['’]ve hit your ((?:[\w-]+ )*)limit(?:\s*[·.]|$)/i.exec(text.trim());
  if (!hit) return;
  const window = /session/i.test(hit[1]!) ? "session" : /weekly/i.test(hit[1]!) ? "weekly" : undefined;
  return { ...(window ? { window } : {}), ...clockReset(text, now) };
}

function pooled(text: string, now: number): Limit | undefined {
  if (!/all available accounts have exhausted a shared session or weekly usage limit/i.test(text)) return;
  const when = /earliest reset at (\d{4}-\d\d-\d\dT[\d:.]+Z)/i.exec(text)?.[1];
  return when ? reset(Date.parse(when), now) : {};
}

const quota = (usageLimit: Limit) => ({ failure: { kind: "usageLimitReached" as const, usageLimit } });

/** Claude processes are scoped to one input. Never share rejection state
 * between accounts or reclassify normal model prose as a provider error. */
export class ClaudeUsageLimits {
  private readonly rejected = new Map<string, number | undefined>();
  private authentication = false;
  private limited = false;
  private evidence: Evidence | null = null;
  private line?: Limit;
  private pool?: Limit;
  private readonly now: () => number;
  constructor(now = Date.now) {
    this.now = now;
  }

  observe(frame: Frame) {
    if (frame.type !== "rate_limit_event" || frame.parent_tool_use_id) return;
    const info = frame.rate_limit_info as Frame | undefined;
    if (!info) return;
    const key = typeof info.rateLimitType === "string" ? info.rateLimitType : "unknown";
    if (info.isUsingOverage === true || info.overageInUse === true ||
        ["allowed", "allowed_warning"].some(value => info.status === value || info.overageStatus === value)) {
      this.rejected.delete(key);
    } else if (info.status === "rejected") {
      const at = typeof info.resetsAt === "number" ? info.resetsAt * 1000 : undefined;
      this.rejected.set(key, at);
    }
  }

  private current(): Limit | undefined {
    const now = this.now();
    const active = [...this.rejected].filter(([, at]) => at === undefined || at > now);
    if (!active.length) return;
    const types = new Set(active.map(([key]) => windows.get(key)));
    const window = types.size === 1 ? [...types][0] : undefined;
    const last = Math.max(...active.map(([, at]) => at ?? NaN));
    return { ...(window ? { window } : {}), ...reset(last, now) };
  }

  assistant(frame: Frame) {
    if (frame.type !== "assistant" || frame.parent_tool_use_id) return null;
    if (frame.error === "authentication_failed") this.authentication = true;
    if (frame.error !== "rate_limit" && frame.api_error !== "usage_limit_reached") {
      if (frame.error || frame.api_error) this.evidence = { cause: "other" };
      return null;
    }
    this.limited = true;
    const content = (frame.message as Frame | undefined)?.content;
    const text = Array.isArray(content) ? content.filter(part => part?.type === "text" &&
      typeof part.text === "string").map(part => part.text).join("\n") : "";
    const info = (frame.api_error_params as Frame | undefined)?.rate_limit_info;
    if (info) this.observe({ type: "rate_limit_event", rate_limit_info: info });
    // Only persist explicit evidence. A rejection can be lifted before the
    // terminal result, so look it up again instead of copying its reset.
    const pool = pooled(text, this.now());
    const line = limitLine(text, this.now());
    if (pool) this.pool = pool;
    if (line) this.line = line;
    const typed = pool || line || frame.api_error === "usage_limit_reached";
    this.evidence = { cause: typed ? "quota" : "untyped" };
    const limit = pool ?? this.current() ?? line;
    return limit || typed ? quota(limit ?? {}) : null;
  }

  result(frame: Frame, failed: boolean, evidence = this.evidence) {
    if (!failed || (frame.api_error_status != null && frame.api_error_status !== 429)) return null;
    const text = typeof frame.result === "string" ? frame.result : "";
    const pool = pooled(text, this.now()) ?? this.pool;
    if (pool) return quota(pool);
    if (evidence?.cause === "other") return null;
    const line = limitLine(text, this.now());
    const known = this.current();
    if (line || evidence?.cause === "quota") return quota(known ?? line ?? this.line ?? {});
    return evidence?.cause === "untyped" && known ? quota(known) : null;
  }

  failure(frame: Frame): DiagnosticEvent | undefined {
    const status = frame.api_error_status;
    const limit = this.result(frame, true)?.failure.usageLimit;
    const level = "error";
    if (status === 401 || status === 403 || (this.authentication && status !== 429))
      return { level, operation: "cli.claude.auth", code: "MODEL_CONNECTION_AUTH",
        ...(status === 401 || status === 403 ? { status } : {}) };
    if (!limit && status !== 429 && !(this.limited && status == null)) return;
    const kind = limit ? "quota" + (limit.window ? "." + limit.window.toLowerCase() : "") : "rate-limit";
    const durationMs = (limit?.resetsAt ?? 0) - this.now();
    return { level, operation: "cli.claude." + kind, code: "MODEL_CONNECTION_RATE_LIMIT",
      ...(status === 429 ? { status } : {}),
      ...(durationMs > 0 ? { durationMs } : {}) };
  }
}
