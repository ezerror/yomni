import { useEffect, useState } from "react";
import { Popover } from "radix-ui";
import type { ModelAccountStatus } from "@yomni/contracts";
import type {
  ModelEndpointUsageEntry,
  ModelProviderUsage,
} from "@yomni/contracts/model-endpoint";
import { formatProviderBalance, QuotaRow } from "./account-usage.js";
import { ArrowUpRight, BarChart3, RefreshCw } from "./icons.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { focusPopoverSurface } from "./popover-focus.js";
import { IconButton } from "./primitives.js";
import { useUi } from "./provider.js";
import { Tooltip } from "./tooltip.js";

export interface UsageQuotaAccount {
  id: string;
  vendor: string;
  label: string;
  status: ModelAccountStatus;
}

export interface UsageToday {
  tokens: number;
  inputTokens: number;
  outputTokens: number;
}

const messages = {
  en: {
    title: "Model usage",
    refresh: "Refresh usage",
    details: "Open usage statistics",
    quotas: "Subscription limits and balances",
    noQuotas: "No subscription limits or balances available.",
    quotaError: "Couldn't load subscription limits. Try refreshing.",
    quotaStale: "Showing the last available limits. Try refreshing.",
    signIn: "Sign in again in Model settings to see limits.",
    providerError: "Couldn't load API usage. Try refreshing.",
    providerStale: "Showing the last available usage. Try refreshing.",
    apiKey: "Check the API key in Model settings.",
    noPlan: "No active plan",
    noUsage: "No usage reported",
    unavailableBalance: "Insufficient balance",
    balance: "Balance",
    loading: "Loading…",
    today: "Today in Yomni",
    total: "Total tokens",
    input: "Input",
    output: "Output",
    usageError: "Couldn't load today's usage. Try refreshing.",
  },
  zh: {
    title: "模型用量",
    refresh: "刷新用量",
    details: "打开用量统计",
    quotas: "订阅额度和余额",
    noQuotas: "暂无可显示的订阅额度或余额。",
    quotaError: "无法读取订阅额度，请刷新重试。",
    quotaStale: "当前显示上次获取的额度，请刷新重试。",
    signIn: "请在模型设置中重新登录，查看订阅额度。",
    providerError: "无法读取 API 用量，请刷新重试。",
    providerStale: "当前显示上次获取的用量，请刷新重试。",
    apiKey: "请在模型设置中检查 API 密钥。",
    noPlan: "未开通套餐",
    noUsage: "服务暂未返回用量",
    unavailableBalance: "余额不足",
    balance: "账户余额",
    loading: "正在加载…",
    today: "今日 Yomni 用量",
    total: "Token 总量",
    input: "输入",
    output: "输出",
    usageError: "无法读取今日用量，请刷新重试。",
  },
};

function apiUsageNotice(
  usage: ModelProviderUsage,
  copy: (typeof messages)["en"],
) {
  if (usage.stale) return copy.providerStale;
  if (usage.error === "auth" || usage.error === "no-credentials")
    return copy.apiKey;
  if (usage.state === "unavailable") return copy.providerError;
  if (usage.noPlan) return copy.noPlan;
  if (usage.available === false) return copy.unavailableBalance;
  if (!usage.balances?.length && !usage.account?.windows.length)
    return copy.noUsage;
}

export function UsagePopover({
  locale = "en",
  open,
  onOpenChange,
  accounts,
  accountsLoading,
  accountsError,
  apiUsage,
  apiUsageLoading = false,
  apiUsageError = false,
  today,
  todayLoading,
  todayError,
  onRefresh,
  onDetails,
}: {
  locale?: "en" | "zh";
  open: boolean;
  onOpenChange(open: boolean): void;
  accounts?: readonly UsageQuotaAccount[] | undefined;
  accountsLoading: boolean;
  accountsError: boolean;
  apiUsage?: readonly ModelEndpointUsageEntry[] | undefined;
  apiUsageLoading?: boolean;
  apiUsageError?: boolean;
  today?: UsageToday | undefined;
  todayLoading: boolean;
  todayError: boolean;
  onRefresh(): void;
  onDetails(): void;
}) {
  const { portal } = useUi();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [open]);

  const copy = messages[locale];
  const quotaLoading = accountsLoading || apiUsageLoading;
  const busy = quotaLoading || todayLoading;
  const rows = [
    ...(accounts ?? []).map(({ id, ...account }) => ({
      ...account,
      key: `account:${id}`,
      usage: undefined,
    })),
    ...(apiUsage ?? []).map(({ profileId, profileName, usage }) => ({
      key: `api:${profileId}`,
      vendor: usage.providerName ?? profileName,
      label: profileName,
      status: usage.account,
      usage,
    })),
  ];
  const numberLocale = locale === "zh" ? "zh-CN" : "en";
  const exact = new Intl.NumberFormat(numberLocale);
  const compact = new Intl.NumberFormat(numberLocale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setNow(Date.now());
        onOpenChange(next);
      }}
    >
      <Tooltip content={copy.title} side="right">
        <Popover.Trigger asChild>
          <IconButton
            aria-label={copy.title}
            variant="ghost"
            size="icon"
            className="yomni-usage-trigger"
          >
            <BarChart3 size={18} aria-hidden="true" />
          </IconButton>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal container={portal}>
        <Popover.Content
          className="yomni-usage-popover"
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={{ top: 36, right: 10, bottom: 10, left: 10 }}
          aria-label={copy.title}
          onOpenAutoFocus={focusPopoverSurface}
        >
          <header className="yomni-usage-header">
            <strong>{copy.title}</strong>
            <IconButton
              aria-label={copy.details}
              title={copy.details}
              onClick={onDetails}
              size="icon"
              variant="secondary"
            >
              <ArrowUpRight size={15} aria-hidden="true" />
            </IconButton>
            <IconButton
              aria-label={copy.refresh}
              title={copy.refresh}
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) onRefresh();
              }}
              size="icon"
              variant="secondary"
            >
              <RefreshCw
                size={15}
                className={busy ? "yomni-spin" : undefined}
              />
            </IconButton>
          </header>
          <div className="yomni-usage-body">
            <section
              className="yomni-usage-quotas"
              aria-label={copy.quotas}
              aria-busy={quotaLoading}
            >
              {rows.map(({ key, vendor, label, status, usage }) => {
                const name = status?.product || vendor;
                const needsLogin =
                  status?.state === "signed-out" || status?.error === "auth";
                let notice: string | undefined;
                if (usage) notice = apiUsageNotice(usage, copy);
                else if (needsLogin) notice = copy.signIn;
                else if (status?.state === "unavailable")
                  notice = status.windows.length
                    ? copy.quotaStale
                    : copy.quotaError;
                return (
                  <section key={key} className="yomni-usage-account">
                    <header>
                      <ModelBrandIcon model={vendor} size={20} />
                      <strong>{name}</strong>
                      {status?.plan && (
                        <span className="yomni-usage-plan">
                          {status.plan.replaceAll("_", " ")}
                        </span>
                      )}
                      {label && label !== name && label !== vendor && (
                        <span className="yomni-usage-account-label">
                          {label}
                        </span>
                      )}
                    </header>
                    {status?.windows.map((window) => (
                      <QuotaRow
                        key={window.id}
                        value={window}
                        now={now}
                        zh={locale === "zh"}
                        compact
                      />
                    ))}
                    {!!usage?.balances?.length && (
                      <dl className="yomni-usage-balances">
                        {usage.balances.map(({ currency, total }) => (
                          <div key={currency}>
                            <dt>
                              {copy.balance} · {currency}
                            </dt>
                            <dd>
                              {formatProviderBalance(total, currency, locale)}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {notice && (
                      <span className="yomni-usage-notice">{notice}</span>
                    )}
                  </section>
                );
              })}
              {accountsError && (
                <span className="yomni-usage-notice" role="status">
                  {copy.quotaError}
                </span>
              )}
              {apiUsageError && (
                <span className="yomni-usage-notice" role="status">
                  {copy.providerError}
                </span>
              )}
              {!rows.length && !accountsError && !apiUsageError && (
                <span className="yomni-usage-notice" role="status">
                  {quotaLoading ? copy.loading : copy.noQuotas}
                </span>
              )}
            </section>
            <section className="yomni-usage-today" aria-busy={todayLoading}>
              <header>
                <strong>{copy.today}</strong>
              </header>
              {today && (
                <>
                  <dl className="yomni-usage-total">
                    <dt>{copy.total}</dt>
                    <dd aria-label={exact.format(today.tokens)}>
                      {compact.format(today.tokens)}
                    </dd>
                  </dl>
                  <div className="yomni-usage-token-share" aria-hidden="true">
                    <span
                      data-kind="input"
                      style={{ flexGrow: today.inputTokens }}
                    />
                    <span
                      data-kind="output"
                      style={{ flexGrow: today.outputTokens }}
                    />
                  </div>
                  <dl className="yomni-usage-token-breakdown">
                    {(
                      [
                        ["input", copy.input, today.inputTokens],
                        ["output", copy.output, today.outputTokens],
                      ] as const
                    ).map(([kind, label, value]) => (
                      <div key={kind} data-kind={kind}>
                        <dt>{label}</dt>
                        <dd aria-label={exact.format(value)}>
                          {compact.format(value)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </>
              )}
              {todayError || !today ? (
                <span className="yomni-usage-notice" role="status">
                  {todayError ? copy.usageError : copy.loading}
                </span>
              ) : null}
            </section>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
