import { describe, expect, it, vi } from "vitest";
import type { OAuthCredential } from "@earendil-works/pi-ai";
import {
  accountIdentity,
  readAccountUsage,
  readChatgptAccountUsage,
} from "../src/account-usage";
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
          rate_limit_reset_credits: { available_count: 0 },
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

describe("ChatGPT subscription quota recovery", () => {
  const usage = () =>
    Response.json({
      rate_limit: { primary_window: { used_percent: 10 } },
      rate_limit_reset_credits: { available_count: 0 },
    });
  function fixture() {
    const stored: OAuthCredential = {
      type: "oauth",
      access: "old-fixture-access",
      refresh: "old-fixture-refresh",
      expires: Date.now() + 3600_000,
    };
    const renewed = {
      ...stored,
      access: "new-fixture-access",
      refresh: "new-fixture-refresh",
    };
    const request = vi.fn<typeof fetch>();
    const refresh = vi.fn(async (_previous: OAuthCredential) => renewed);
    const read = () =>
      readChatgptAccountUsage(
        "openai-codex",
        stored,
        new AbortController().signal,
        refresh,
        request,
      );
    const headers = () =>
      request.mock.calls.map(([, init]) =>
        new Headers(init?.headers).get("Authorization"),
      );
    return { stored, request, refresh, read, headers };
  }
  it("renews an expired token before fetching quota", async () => {
    const f = fixture();
    f.stored.expires = 0;
    f.request.mockResolvedValueOnce(usage());
    await expect(f.read()).resolves.toMatchObject({ state: "ready" });
    expect(f.refresh).toHaveBeenCalledExactlyOnceWith(f.stored);
    expect(f.headers()).toEqual(["Bearer new-fixture-access"]);
  });
  it("renews and retries once when quota rejects a token inside its stored validity", async () => {
    const f = fixture();
    f.request
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(usage());
    await expect(f.read()).resolves.toMatchObject({
      state: "ready",
      windows: [{ remainingPercent: 90 }],
    });
    expect(f.refresh).toHaveBeenCalledExactlyOnceWith(f.stored);
    expect(f.headers()).toEqual([
      "Bearer old-fixture-access",
      "Bearer new-fixture-access",
    ]);
  });
  it.each([
    ["auth", 401],
    ["forbidden", 403],
  ] as const)(
    "preserves the %s result from a freshly renewed token",
    async (error, code) => {
      const f = fixture();
      f.request
        .mockResolvedValueOnce(new Response(null, { status: 403 }))
        .mockResolvedValueOnce(new Response(null, { status: code }));
      await expect(f.read()).resolves.toMatchObject({
        state: "unavailable",
        error,
      });
      expect(f.refresh).toHaveBeenCalledTimes(1);
      expect(f.request).toHaveBeenCalledTimes(2);
    },
  );
  it.each([
    [
      "auth",
      'OpenAI Codex token refresh failed (401): {"error":{"code":"refresh_token_reused"}}',
    ],
    [
      "auth",
      'OpenAI OAuth token request failed (400): {"error":"invalid_grant"}',
    ],
    ["network", "OpenAI Codex token refresh failed (503): Service Unavailable"],
    ["network", "OpenAI Codex token refresh failed (403): Forbidden"],
  ] as const)("classifies refresh failure as %s", async (error, message) => {
    const f = fixture();
    f.request.mockResolvedValueOnce(new Response(null, { status: 401 }));
    f.refresh.mockRejectedValueOnce(new Error(message));
    await expect(f.read()).resolves.toMatchObject({
      state: "unavailable",
      error,
      windows: [],
    });
    expect(f.request).toHaveBeenCalledTimes(1);
  });
  it("leaves quota throttling separate from authentication", async () => {
    const f = fixture();
    f.request.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await expect(f.read()).resolves.toMatchObject({ error: "rate-limited" });
    expect(f.refresh).not.toHaveBeenCalled();
  });
});

describe("ChatGPT reset card details", () => {
  const read = (request: typeof fetch) =>
    readAccountUsage(
      "openai-codex",
      { access: "fixture", accountId: "fixture-workspace" },
      new AbortController().signal,
      request,
    );
  const usage = () =>
    Response.json({
      rate_limit: { primary_window: { used_percent: 12 } },
      rate_limit_reset_credits: { available_count: 3 },
    });
  it("reads individual cards on the same account and sorts them by their own expiry", async () => {
    const card = (
      id: string,
      expires_at: string | null,
      status = "available",
    ) => ({
      id,
      reset_type: "codex_rate_limits",
      status,
      granted_at: "2026-11-30T02:00:00Z",
      expires_at,
    });
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(usage())
      .mockResolvedValueOnce(
        Response.json({
          available_count: 3,
          credits: [
            card("secret-a", "2099-12-22T10:00:00Z"),
            card("secret-b", "2099-12-02T03:00:00Z"),
            card("secret-c", null),
            card("old", "2099-12-02T05:00:00Z", "redeemed"),
          ],
        }),
      );
    const status = await read(request);
    expect(status.resetCredits).toEqual({
      availableCount: 3,
      cards: [
        {
          grantedAt: Date.parse("2026-11-30T02:00:00Z"),
          expiresAt: Date.parse("2099-12-02T03:00:00Z"),
        },
        {
          grantedAt: Date.parse("2026-11-30T02:00:00Z"),
          expiresAt: Date.parse("2099-12-22T10:00:00Z"),
        },
        { grantedAt: Date.parse("2026-11-30T02:00:00Z"), expiresAt: null },
      ],
    });
    expect(request.mock.calls[1]?.[0]).toBe(
      "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits",
    );
    expect(
      new Headers(request.mock.calls[1]?.[1]?.headers).get(
        "ChatGPT-Account-Id",
      ),
    ).toBe("fixture-workspace");
    expect(JSON.stringify(status.resetCredits)).not.toContain("secret");
  });
  it("keeps the quota and available count if the detail read is throttled", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(usage())
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    await expect(read(request)).resolves.toMatchObject({
      state: "ready",
      windows: [{ remainingPercent: 88 }],
      resetCredits: { availableCount: 3 },
    });
  });
});
