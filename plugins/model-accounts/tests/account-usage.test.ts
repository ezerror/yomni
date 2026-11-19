import { describe, expect, it, vi } from "vitest";
import { accountIdentity, readAccountUsage } from "../src/account-usage";
import {
  codexAccountStatus,
  openAiAccountStatus,
  anthropicAccountStatus,
} from "@yomni/model-catalog";

const token = (value: unknown) =>
  `header.${Buffer.from(JSON.stringify(value)).toString("base64url")}.signature`;
describe("account quota projection", () => {
  it("keeps map-only account quota separate from model pools and preserves exhausted credits", () => {
    const window = {
      usedPercent: 39,
      windowDurationMins: 10080,
      resetsAt: 2000000000,
    };
    const result = codexAccountStatus(
      {
        account: {
          type: "chatgpt",
          email: "test@example.test",
          planType: "pro_lite",
        },
      },
      {
        rateLimitsByLimitId: {
          codex: {
            primary: window,
            credits: { balance: "0.00", hasCredits: false },
          },
          premium: {
            limitName: "Premium models",
            primary: { ...window, usedPercent: 90 },
          },
        },
      },
      1000,
    );
    expect(result.identity).toBe("test@example.test");
    expect(result.plan).toBe("pro_lite");
    expect(result.windows[0]).toMatchObject({
      remainingPercent: 61,
      resetsAt: 2000000000000,
    });
    expect(result.pools?.[0]?.windows[0]?.remainingPercent).toBe(10);
    expect(result.credits).toEqual({ balance: "0.00", hasCredits: false });
  });
  it("does not turn absent or malformed readings into available quota", () => {
    expect(
      openAiAccountStatus({ rate_limit: { primary_window: { reset_at: 123 } } })
        .windows,
    ).toEqual([]);
    expect(openAiAccountStatus({}).state).toBe("unavailable");
    expect(
      anthropicAccountStatus({
        five_hour: { utilization: 80, resets_at: "2026-12-01T00:00:00Z" },
        seven_day_sonnet: { utilization: 20 },
      }).pools?.[0]?.windows[0]?.remainingPercent,
    ).toBe(80);
  });
  it("uses only the matching provider endpoint and never returns credentials or private account ids", async () => {
    const access = token({
      email: "mail@example.test",
      "https://api.openai.com/auth": {
        chatgpt_account_id: "private-id",
        chatgpt_plan_type: "pro",
      },
      arbitrarySecret: "hidden",
    });
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          plan_type: "pro_lite",
          rate_limit: {
            primary_window: {
              used_percent: 20,
              limit_window_seconds: 18000,
              reset_after_seconds: 3600,
            },
          },
          credits: { balance: 0, has_credits: false },
        }),
      ),
    );
    const status = await readAccountUsage(
      "openai-codex",
      { access, refresh: "secret" },
      new AbortController().signal,
      request,
    );
    expect(request.mock.calls[0]?.[0]).toBe(
      "https://chatgpt.com/backend-api/wham/usage",
    );
    expect(status).toMatchObject({
      identity: "mail@example.test",
      plan: "pro_lite",
      credits: { balance: "0", hasCredits: false },
    });
    expect(JSON.stringify(status)).not.toMatch(
      /private-id|hidden|signature|secret/,
    );
    expect(accountIdentity({ access: "malformed" })).toEqual({});
  });
  it("distinguishes unsupported, signed-out and failed authentication without losing their meaning", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("", { status: 401 }));
    expect(
      (
        await readAccountUsage(
          "other-provider",
          { access: "token" },
          new AbortController().signal,
          request,
        )
      ).state,
    ).toBe("unsupported");
    expect(request).not.toHaveBeenCalled();
    expect(
      (
        await readAccountUsage(
          "anthropic",
          undefined,
          new AbortController().signal,
          request,
        )
      ).state,
    ).toBe("signed-out");
    expect(
      await readAccountUsage(
        "anthropic",
        { access: "token" },
        new AbortController().signal,
        request,
      ),
    ).toMatchObject({ state: "unavailable", error: "auth" });
  });
});
