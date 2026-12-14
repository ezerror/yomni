import { createHash } from "node:crypto";
import { z } from "zod";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type { ResolvedModelCredentials } from "@yomni/contracts/model-profiles";
import type {
  ModelEndpointUsageEntry,
  ModelProviderUsage,
  ModelProviderUsageRequest,
} from "@yomni/contracts/model-endpoint";
import type { ModelProfile } from "@yomni/contracts/model-profiles";
import type { ModelQuotaWindow } from "@yomni/contracts/model-account-status";

type Integration = {
  kind: "deepseek" | "kimi" | "zhipu" | "opencode";
  providerName: string;
  endpoint: string;
  dashboardUrl: string;
  rawAuthorization?: boolean;
};
/** Claim the actual official product route, never a display name or a proxy credential. */
export function usageIntegration(baseUrl: string): Integration | undefined {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return;
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.protocol !== "https:"
  )
    return;
  const path = url.pathname.replace(/\/+$/, "");
  if (url.origin === "https://api.deepseek.com" && ["", "/v1"].includes(path))
    return {
      kind: "deepseek",
      providerName: "DeepSeek",
      endpoint: "https://api.deepseek.com/user/balance",
      dashboardUrl: "https://platform.deepseek.com/usage",
    };
  if (
    ["https://api.kimi.com", "https://api.kimi.ai"].includes(url.origin) &&
    ["/coding", "/coding/v1"].includes(path)
  )
    return {
      kind: "kimi",
      providerName: "Kimi Code",
      endpoint: `${url.origin}/coding/v1/usages`,
      dashboardUrl:
        url.origin === "https://api.kimi.com"
          ? "https://www.kimi.com/code/console"
          : "https://www.kimi.ai/code/console",
    };
  if (
    ["https://open.bigmodel.cn", "https://api.z.ai"].includes(url.origin) &&
    (path === "/api/anthropic" || path.startsWith("/api/coding/"))
  )
    return {
      kind: "zhipu",
      providerName:
        url.origin === "https://api.z.ai"
          ? "Z.ai Coding Plan"
          : "GLM Coding Plan",
      endpoint: `${url.origin}/api/monitor/usage/quota/limit`,
      dashboardUrl:
        url.origin === "https://api.z.ai"
          ? "https://z.ai/manage-apikey/coding-plan/personal/my-plan"
          : "https://www.bigmodel.cn/coding-plan/personal/usage",
      rawAuthorization: true,
    };
  if (
    url.origin === "https://opencode.ai" &&
    ["/zen/go", "/zen/go/v1"].includes(path)
  )
    return {
      kind: "opencode",
      providerName: "OpenCode Go",
      endpoint: "https://opencode.ai/zen/go/v1/usage",
      dashboardUrl: "https://opencode.ai/console",
    };
}
const object = (value: unknown): Record<string, unknown> =>
  z.record(z.unknown()).parse(value);
const percent = (value: unknown) =>
  z.number().finite().min(0).max(100).parse(value);
const decimal = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const instant = (value: unknown): number | undefined => {
  const time =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Date.parse(value)
        : NaN;
  return Number.isFinite(time) && time > 0 ? time : undefined;
};
export function parseProviderUsage(
  kind: Integration["kind"],
  raw: unknown,
  now: number,
): ModelProviderUsage {
  const body = object(raw);
  if (kind === "deepseek") {
    const payload = z
      .object({
        is_available: z.boolean(),
        balance_infos: z.array(
          z.object({
            currency: z.enum(["CNY", "USD"]),
            total_balance: decimal,
            granted_balance: decimal,
            topped_up_balance: decimal,
          }),
        ),
      })
      .parse(body);
    return {
      state: "ready",
      observedAt: now,
      available: payload.is_available,
      balances: payload.balance_infos.map((line) => ({
        currency: line.currency,
        total: line.total_balance,
        granted: line.granted_balance,
        toppedUp: line.topped_up_balance,
      })),
    };
  }
  const windows: ModelQuotaWindow[] = [];
  let plan: string | undefined;
  const add = (id: string, used: number, reset: unknown, minutes?: number) => {
    const resetsAt = instant(reset);
    windows.push({
      id,
      remainingPercent: 100 - percent(used),
      ...(resetsAt ? { resetsAt } : {}),
      ...(minutes ? { minutes } : {}),
    });
  };
  if (kind === "kimi") {
    const usages = object(body.usages);
    for (const [id, minutes] of [
      ["limit_5h", 300],
      ["limit_7d", 10080],
      ["limit_month_total", 0],
      ["limit_month_code", 0],
    ] as const) {
      if (usages[id] == null) continue;
      const meter = object(usages[id]);
      const ratio =
        typeof meter.used_ratio === "string"
          ? Number(decimal.parse(meter.used_ratio))
          : z.number().finite().min(0).parse(meter.used_ratio);
      if (ratio < 0) throw new Error("Invalid usage ratio");
      add(id, Math.min(100, ratio * 100), meter.reset_time, minutes);
    }
  } else if (kind === "opencode") {
    const usage = object(body.usage);
    for (const [id, minutes] of [
      ["rolling", 300],
      ["weekly", 10080],
      ["monthly", 0],
    ] as const) {
      if (usage[id] == null) continue;
      const meter = object(usage[id]);
      z.enum(["ok", "rate-limited"]).parse(meter.status);
      add(id, percent(meter.percent), meter.resetsAt, minutes);
    }
  } else {
    if (body.success === false) {
      const message = typeof body.msg === "string" ? body.msg : "";
      if (
        /coding[ _-]*plan/i.test(message) &&
        /不存在|没有|未开通|not exist|not found|not have|no coding plan|not subscribed/i.test(
          message,
        )
      )
        return { state: "ready", observedAt: now, noPlan: true };
      throw new Error("Invalid quota response");
    }
    const data = object(body.data);
    if (typeof data.level === "string") plan = data.level;
    for (const raw of z.array(z.unknown()).parse(data.limits)) {
      const line = object(raw);
      if (!["TOKENS_LIMIT", "CREDIT_LIMIT"].includes(String(line.type)))
        continue;
      // Unclassified meters stay unclassified; do not guess a billing window.
      const minutes =
        line.unit === 3 ? 300 : line.unit === 6 ? 10080 : undefined;
      if (minutes)
        add(
          minutes === 300 ? "five-hour" : "weekly",
          percent(line.percentage),
          line.nextResetTime,
          minutes,
        );
    }
  }
  return {
    state: "ready",
    observedAt: now,
    account: {
      state: "ready",
      observedAt: now,
      windows,
      ...(plan ? { plan } : {}),
    },
  };
}

type Cache = {
  value?: ModelProviderUsage;
  attemptedAt: number;
  promise?: Promise<ModelProviderUsage>;
};
export const usageReadPermission = (pluginId: string) => pluginId + ".usage.read";
export const API_USAGE_READ = usageReadPermission("yomni.model-api");

export class ProviderUsageService {
  private cache = new Map<string, Cache>();
  constructor(
    private host: PluginContext,
    private fetcher: typeof fetch = fetch,
    private now = Date.now,
  ) {}
  close() {
    this.cache.clear();
  }
  async read(
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<ModelProviderUsage> {
    assertServiceCallPermissions(context, ["yomni.models.write"]);
    const input = z
      .object({
        profileId: z.string().trim().min(1).max(200),
        forceRefresh: z.boolean().default(false),
      })
      .strict()
      .parse(raw);
    return this.readProfile(input, context.signal);
  }

  async snapshot(
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<readonly ModelEndpointUsageEntry[]> {
    assertServiceCallPermissions(context, [usageReadPermission(this.host.pluginId)], { readOnly: true });
    const { forceRefresh } = z
      .object({ forceRefresh: z.boolean().default(false) })
      .strict()
      .parse(raw);
    const { signal } = context;
    const profiles = (await this.host.services!.profiles!.call(
      "list",
      {},
      { signal },
    )) as readonly ModelProfile[];
    const supported = profiles.flatMap((profile) => {
      if (!profile.enabled) return [];
      const integration = this.integration(profile);
      return integration ? [{ profile, integration }] : [];
    });
    const entries = await Promise.all(
      supported.map(async ({ profile, integration }) => {
        const usage = await this.readProfile(
          { profileId: profile.id, forceRefresh },
          signal,
          profile.updatedAt,
        ).catch((): ModelProviderUsage => {
          signal.throwIfAborted();
          return {
            state: "unavailable",
            providerName: integration.providerName,
            error: "network",
          };
        });
        return { profileId: profile.id, profileName: profile.name, usage };
      }),
    );
    signal.throwIfAborted();
    return entries.filter(({ usage }) => usage.state !== "unsupported");
  }

  private integration(profile: ModelProfile) {
    if (profile.connection && profile.connection.kind !== "api") return;
    const runtime = profile.runtimeProvider;
    if (
      runtime &&
      (runtime.owner !== this.host.pluginId || runtime.id !== "api")
    )
      return;
    return usageIntegration(profile.baseUrl);
  }

  private async readProfile(
    input: ModelProviderUsageRequest,
    signal: AbortSignal,
    expectedRevision?: string,
  ): Promise<ModelProviderUsage> {
    const credentials = (await this.host.services!.credentials!.call(
      "resolve",
      { id: input.profileId, purpose: "configuration" },
      { signal },
    )) as ResolvedModelCredentials;
    signal.throwIfAborted();
    const { profile, apiKey } = credentials;
    if (
      expectedRevision !== undefined &&
      (!profile.enabled || profile.updatedAt !== expectedRevision)
    )
      return { state: "unsupported" };
    const integration = this.integration(profile);
    if (!integration) return { state: "unsupported" };
    const metadata = {
      providerName: integration.providerName,
      dashboardUrl: integration.dashboardUrl,
    };
    if (!apiKey)
      return { ...metadata, state: "unavailable", error: "no-credentials" };
    const key = createHash("sha256")
      .update(`${profile.id}:${profile.updatedAt}:${apiKey}`)
      .digest("hex");
    const cached = this.cache.get(key);
    if (cached?.promise) return cached.promise;
    if (
      cached?.value &&
      this.now() - cached.attemptedAt < (input.forceRefresh ? 15000 : 300000)
    )
      return cached.value;
    const entry: Cache = {
      attemptedAt: this.now(),
      ...(cached?.value ? { value: cached.value } : {}),
    };
    this.cache.set(key, entry);
    // Bound old revisions without persisting balances or retaining credentials.
    if (this.cache.size > 128)
      this.cache.delete(this.cache.keys().next().value!);
    entry.promise = (async () => {
      let error: ModelProviderUsage["error"] = "network";
      try {
        const response = await this.fetcher(integration.endpoint, {
          method: "GET",
          redirect: "error",
          headers: {
            Authorization: integration.rawAuthorization
              ? apiKey
              : `Bearer ${apiKey}`,
          },
          signal: AbortSignal.any([
            // A coalesced read belongs to the provider, so switching one view
            // does not cancel another subscriber's request or poison its cache.
            this.host.signal,
            AbortSignal.timeout(10000),
          ]),
        });
        if (!response.ok)
          error =
            response.status === 401 || response.status === 403
              ? "auth"
              : response.status === 429
                ? "rate-limited"
                : "network";
        else {
          error = "invalid-response";
          const result = {
            ...parseProviderUsage(
              integration.kind,
              await response.json(),
              this.now(),
            ),
            ...metadata,
          };
          entry.value = result;
          return result;
        }
      } catch {
        this.host.signal.throwIfAborted();
      }
      const result: ModelProviderUsage =
        cached?.value?.state === "ready"
          ? { ...cached.value, stale: true, error }
          : { ...metadata, state: "unavailable", error };
      entry.value = result;
      return result;
    })().finally(() => {
      delete entry.promise;
    });
    return entry.promise;
  }
}
