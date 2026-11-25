import { describe, expect, it, vi } from "vitest";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  API_USAGE_READ,
  ProviderUsageService,
  parseProviderUsage,
  usageIntegration,
} from "../src/account-usage";
const balance = {
  is_available: true,
  balance_infos: [
    {
      currency: "CNY",
      total_balance: "1.70",
      topped_up_balance: "1.70",
      granted_balance: "0.00",
    },
  ],
};
function fixture(baseUrl = "https://api.deepseek.com/v1") {
  let now = 100000;
  const signal = new AbortController().signal;
  const profile = {
    id: "one",
    name: "Primary",
    enabled: true,
    baseUrl,
    updatedAt: "v1",
    protocol: "openai-chat",
  };
  const credentials = { profile, apiKey: "private-key" };
  const resolve = vi.fn(
    async (_method: string, _input: { id: string }) => credentials,
  );
  const list = vi.fn(async () => [profile]);
  const host = {
    signal,
    pluginId: "yomni.model-api",
    services: { credentials: { call: resolve }, profiles: { call: list } },
  } as unknown as PluginContext;
  const context = {
    signal,
    callerAuthority: {
      signal,
      available: () => true,
      grantedPermissions: ["yomni.models.write"],
    },
  } as unknown as ServiceCallContext;
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify(balance)));
  return {
    service: new ProviderUsageService(host, fetcher, () => now),
    context,
    readOnlyContext: {
      ...context,
      callerAuthority: {
        ...context.callerAuthority!,
        grantedPermissions: [API_USAGE_READ],
        permissionBudget: [API_USAGE_READ],
        readOnly: true,
      },
    },
    profile,
    credentials,
    resolve,
    list,
    fetcher,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
describe("official provider account usage", () => {
  it("claims official products and excludes proxies, API billing products and URL credentials", () => {
    for (const url of [
      "https://proxy.example/v1",
      "https://api.deepseek.com.evil.example",
      "https://api.deepseek.com/custom",
      "https://open.bigmodel.cn/api/paas/v4",
      "https://api.kimi.com/v1",
      "https://api.deepseek.com/?key=x",
      "https://key@api.deepseek.com",
    ])
      expect(usageIntegration(url)).toBeUndefined();
    expect(usageIntegration("https://api.kimi.ai/coding/v1")?.endpoint).toBe(
      "https://api.kimi.ai/coding/v1/usages",
    );
    expect(
      usageIntegration("https://api.z.ai/api/coding/paas/v4")?.rawAuthorization,
    ).toBe(true);
    expect(usageIntegration("https://opencode.ai/zen/go/v1")?.kind).toBe(
      "opencode",
    );
  });
  it("reads exact decimal balance facts, including zero, and rejects malformed amounts", () => {
    expect(parseProviderUsage("deepseek", balance, 7)).toMatchObject({
      state: "ready",
      observedAt: 7,
      balances: [{ total: "1.70", granted: "0.00", currency: "CNY" }],
    });
    expect(() =>
      parseProviderUsage(
        "deepseek",
        {
          ...balance,
          balance_infos: [
            { ...balance.balance_infos[0], total_balance: "1e3" },
          ],
        },
        7,
      ),
    ).toThrow();
    expect(() =>
      parseProviderUsage("deepseek", { is_available: true }, 7),
    ).toThrow();
  });
  it("keeps Kimi, GLM and OpenCode windows distinct and does not invent missing limits", () => {
    expect(
      parseProviderUsage(
        "kimi",
        {
          usages: {
            limit_5h: {
              used_ratio: "0.25",
              reset_time: "2027-01-01T00:00:00Z",
            },
            limit_month_code: { used_ratio: 0 },
          },
        },
        1,
      ).account?.windows,
    ).toMatchObject([
      { id: "limit_5h", remainingPercent: 75, minutes: 300 },
      { id: "limit_month_code", remainingPercent: 100 },
    ]);
    expect(
      parseProviderUsage(
        "zhipu",
        {
          success: true,
          data: {
            level: "pro",
            limits: [
              {
                type: "CREDIT_LIMIT",
                unit: 6,
                percentage: 60,
                nextResetTime: 2000000,
              },
              { type: "TOKENS_LIMIT", unit: 3, percentage: 10 },
            ],
          },
        },
        1,
      ).account,
    ).toMatchObject({
      plan: "pro",
      windows: [
        { minutes: 10080, remainingPercent: 40 },
        { minutes: 300, remainingPercent: 90 },
      ],
    });
    expect(
      parseProviderUsage(
        "opencode",
        {
          usage: {
            rolling: { percent: 20, status: "ok" },
            monthly: { percent: 100, status: "rate-limited" },
          },
        },
        1,
      ).account?.windows,
    ).toMatchObject([
      { id: "rolling", remainingPercent: 80 },
      { id: "monthly", remainingPercent: 0 },
    ]);
    expect(
      parseProviderUsage("zhipu", { success: false, msg: "no coding plan" }, 1),
    ).toMatchObject({ state: "ready", noPlan: true });
    expect(
      parseProviderUsage("kimi", { usages: {} }, 1).account?.windows,
    ).toEqual([]);
  });
  it("uses backend credentials only at the official endpoint, coalesces reads and caches per credential revision", async () => {
    const f = fixture();
    const request = { profileId: "one" };
    const values = await Promise.all([
      f.service.read(request, f.context),
      f.service.read(request, f.context),
    ]);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(f.fetcher).toHaveBeenCalledWith(
      "https://api.deepseek.com/user/balance",
      expect.objectContaining({
        redirect: "error",
        headers: { Authorization: "Bearer private-key" },
      }),
    );
    expect(JSON.stringify(values)).not.toContain("private-key");
    await f.service.read({ ...request, forceRefresh: true }, f.context);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    f.profile.updatedAt = "v2";
    f.credentials.apiKey = "another-key";
    f.fetcher.mockResolvedValueOnce(new Response(JSON.stringify(balance)));
    await f.service.read(request, f.context);
    expect(f.fetcher).toHaveBeenCalledTimes(2);
  });
  it("maps authentication failures, preserves stale facts on refresh failure and does no I/O for unsupported sources", async () => {
    const unsupported = fixture("https://relay.example/v1");
    expect(
      await unsupported.service.read({ profileId: "one" }, unsupported.context),
    ).toEqual({ state: "unsupported" });
    expect(unsupported.fetcher).not.toHaveBeenCalled();
    const f = fixture();
    await f.service.read({ profileId: "one" }, f.context);
    f.advance(16000);
    f.fetcher.mockResolvedValueOnce(new Response("", { status: 401 }));
    expect(
      await f.service.read({ profileId: "one", forceRefresh: true }, f.context),
    ).toMatchObject({
      state: "ready",
      stale: true,
      error: "auth",
      balances: [{ total: "1.70" }],
    });
    f.service.close();
    f.fetcher.mockResolvedValueOnce(new Response("", { status: 429 }));
    expect(await f.service.read({ profileId: "one" }, f.context)).toMatchObject(
      {
        state: "unavailable",
        error: "rate-limited",
        dashboardUrl: "https://platform.deepseek.com/usage",
      },
    );
  });
  it("keeps a shared read alive when one view leaves", async () => {
    const f = fixture();
    const controller = new AbortController();
    let finish!: (response: Response) => void;
    f.fetcher.mockImplementationOnce(
      async () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const first = f.service.read(
      { profileId: "one" },
      { ...f.context, signal: controller.signal },
    );
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledOnce());
    controller.abort();
    const second = f.service.read({ profileId: "one" }, f.context);
    const request = f.fetcher.mock.calls[0]![1]!;
    expect(request.signal?.aborted).toBe(false);
    finish(new Response(JSON.stringify(balance)));
    await first;
    expect(await second).toMatchObject({
      state: "ready",
      balances: [{ total: "1.70" }],
    });
    expect(f.fetcher).toHaveBeenCalledOnce();
  });
  it("rejects a caller without management authority before credential access", async () => {
    const f = fixture();
    await expect(
      f.service.read({ profileId: "one" }, {
        ...f.context,
        callerAuthority: undefined,
      } as unknown as ServiceCallContext),
    ).rejects.toMatchObject({ code: "PERMISSION" });
    expect(f.resolve).not.toHaveBeenCalled();
  });
  it("allows listing quotas with the read grant alone and keeps model management separate", async () => {
    const f = fixture();
    await expect(f.service.snapshot({}, f.context)).rejects.toMatchObject({
      code: "PERMISSION",
    });
    await expect(
      f.service.read({ profileId: "one" }, f.readOnlyContext),
    ).rejects.toMatchObject({ code: "PERMISSION" });
    expect(f.list).not.toHaveBeenCalled();
    expect(f.resolve).not.toHaveBeenCalled();

    const entries = await f.service.snapshot({}, f.readOnlyContext);
    expect(entries).toMatchObject([
      {
        profileId: "one",
        profileName: "Primary",
        usage: { providerName: "DeepSeek", balances: [{ total: "1.70" }] },
      },
    ]);
    expect(JSON.stringify(entries)).not.toContain("private-key");
  });

  it("skips disabled and unsupported profiles and keeps results when one connection fails", async () => {
    const f = fixture();
    const kimi = {
      ...f.profile,
      id: "kimi",
      baseUrl: "https://api.kimi.com/coding/v1",
    };
    const go = {
      ...f.profile,
      id: "go",
      baseUrl: "https://opencode.ai/zen/go/v1",
    };
    f.list.mockResolvedValueOnce([
      kimi,
      go,
      { ...f.profile, id: "disabled", enabled: false },
      { ...f.profile, id: "proxy", baseUrl: "https://proxy.example/v1" },
    ]);
    f.resolve.mockImplementation(async (_method, { id }) => {
      if (id === "go") throw new Error("Could not open connection credentials");
      return { profile: kimi, apiKey: "kimi-test-key" };
    });
    f.fetcher.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ usages: { limit_7d: { used_ratio: 0.25 } } }),
      ),
    );
    await expect(
      f.service.snapshot({}, f.readOnlyContext),
    ).resolves.toMatchObject([
      {
        profileId: "kimi",
        usage: {
          providerName: "Kimi Code",
          account: { windows: [{ remainingPercent: 75 }] },
        },
      },
      {
        profileId: "go",
        usage: { providerName: "OpenCode Go", state: "unavailable" },
      },
    ]);
    expect(f.resolve.mock.calls.map(([, input]) => input.id)).toEqual([
      "kimi",
      "go",
    ]);
    expect(f.fetcher).toHaveBeenCalledOnce();
  });
});
