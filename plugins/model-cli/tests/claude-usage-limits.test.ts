import { expect, it } from "vitest";
import { ClaudeUsageLimits } from "../src/protocols/claude-usage-limits";

const now = Date.parse("2026-10-15T00:00:00Z");
const rate = (text = "busy") => ({
  type: "assistant", error: "rate_limit", message: { content: [{ type: "text", text }] },
});
const notice = (type: string, hours: number, status = "rejected") => ({
  type: "rate_limit_event",
  rate_limit_info: { status, rateLimitType: type, resetsAt: now / 1000 + hours * 3600 },
});
const rejected = { type: "result", is_error: true, api_error_status: 429 };

it("waits for the last of concurrent limits and hides a reset if any is unknown", () => {
  const limits = new ClaudeUsageLimits(() => now);
  limits.observe(notice("seven_day", 28));
  limits.observe(notice("five_hour", 1));
  limits.assistant(rate());
  expect(limits.failure(rejected)).toMatchObject({ operation: "cli.claude.quota", durationMs: 28 * 3600_000 });
  limits.observe({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "overage" } });
  expect(limits.failure(rejected)).not.toHaveProperty("durationMs");
});

it.each(["allowed", "allowed_warning", "overage", "expired"])(
  "does not retain a cached weekly reset after the account state changes (%s)", scenario => {
    let clock = now;
    const limits = new ClaudeUsageLimits(() => clock);
    limits.observe(notice("seven_day", 1));
    limits.assistant(rate());
    if (scenario === "overage") limits.observe({
      type: "rate_limit_event", rate_limit_info: { ...notice("seven_day", 1).rate_limit_info, isUsingOverage: true },
    });
    else if (scenario === "expired") clock += 3600_000;
    else limits.observe(notice("seven_day", 1, scenario));
    expect(limits.failure(rejected)).toEqual({
      level: "error", operation: "cli.claude.rate-limit", code: "MODEL_CONNECTION_RATE_LIMIT", status: 429,
    });
  },
);

it("keeps an explicit auth error when the untyped final text mentions a reset", () => {
  const limits = new ClaudeUsageLimits(() => now);
  limits.assistant({ type: "assistant", error: "authentication_failed" });
  expect(limits.failure({ result: "You've hit your limit · resets 1am" })?.code).toBe("MODEL_CONNECTION_AUTH");
});

it("ignores unrelated subagent errors and ordinary text", () => {
  const limits = new ClaudeUsageLimits(() => now);
  limits.observe({ ...notice("seven_day", 1), parent_tool_use_id: "other" });
  limits.assistant({ ...rate(), parent_tool_use_id: "other" });
  limits.assistant({ ...rate("You've hit your session limit · resets 3pm"), error: undefined });
  expect(limits.failure({})).toBeUndefined();
  expect(limits.result(rejected, false)).toBeNull();
});

it.each(["3pm (Unknown/Zone)", "24pm (UTC)", "Sep 31, 3pm (UTC)", "Dec 28, 2pm (UTC)"])(
  "does not invent a reset from %s", clock => {
    const limits = new ClaudeUsageLimits(() => now);
    limits.assistant(rate("You've hit your weekly limit · resets " + clock));
    expect(limits.failure(rejected)).not.toHaveProperty("durationMs");
  },
);

it("recognizes a typed rejection with the native reset and no human-readable text", () => {
  const limits = new ClaudeUsageLimits(() => now);
  limits.assistant({ type: "assistant", api_error: "usage_limit_reached",
    api_error_params: notice("seven_day_opus", 4) });
  expect(limits.failure(rejected)).toMatchObject({
    operation: "cli.claude.quota.weeklymodel", durationMs: 4 * 3600_000,
  });
});
