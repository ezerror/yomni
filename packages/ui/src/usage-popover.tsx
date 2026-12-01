import { useEffect, useState } from "react";
import { Popover } from "radix-ui";
import type { ModelAccountStatus } from "@yomni/contracts";
import type {
  ModelEndpointUsageEntry,
  ModelProviderUsage,
} from "@yomni/contracts/model-endpoint";
import { formatProviderBalance, QuotaRow } from "./account-usage.js";
import { BarChart3, RefreshCw } from "./icons.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { focusPopoverSurface } from "./popover-focus.js";
import { IconButton } from "./primitives.js";
import { cx, useUi } from "./provider.js";
import { StatusBarButton } from "./status-bar.js";
import { Tooltip } from "./tooltip.js";
import { UsageDailySummary, type UsageToday } from "./usage-daily-summary.js";

export type { UsageToday } from "./usage-daily-summary.js";

export interface UsageQuotaAccount {
  id: string;
  vendor: string;
  label: string;
  status: ModelAccountStatus;
}

const messages = {
  en: {
    title: "Model usage",
    refresh: "Refresh usage",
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
  },
  zh: {
    title: "模型用量",
    refresh: "刷新用量",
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
  placement = "sidebar",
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
  placement?: "sidebar" | "status-bar";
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
  const inStatusBar = placement === "status-bar";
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
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setNow(Date.now());
        onOpenChange(next);
      }}
    >
      {inStatusBar ? (
        <Popover.Trigger asChild>
          <StatusBarButton label={copy.title}>
            <BarChart3 size={13} aria-hidden="true" />
          </StatusBarButton>
        </Popover.Trigger>
      ) : (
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
      )}
      <Popover.Portal container={portal}>
        <Popover.Content
          className={cx(
            "yomni-usage-popover",
            inStatusBar && "yomni-status-bar-compact-card",
          )}
          side="top"
          align="start"
          sideOffset={inStatusBar ? 6 : 8}
          collisionPadding={{ top: 36, right: 10, bottom: 10, left: 10 }}
          aria-label={copy.title}
          onOpenAutoFocus={focusPopoverSurface}
        >
          <header
            className={cx(
              "yomni-usage-header",
              inStatusBar && "yomni-status-bar-card-header",
            )}
          >
            <strong>{copy.title}</strong>
            <Tooltip content={copy.refresh}>
              <IconButton
                aria-label={copy.refresh}
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onRefresh();
                }}
                size="icon"
                variant={inStatusBar ? "ghost" : "secondary"}
              >
                <RefreshCw
                  size={inStatusBar ? 14 : 15}
                  className={busy ? "yomni-spin" : undefined}
                />
              </IconButton>
            </Tooltip>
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
                      <ModelBrandIcon
                        model={vendor}
                        size={inStatusBar ? 14 : 20}
                      />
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
            <UsageDailySummary
              locale={locale}
              now={now}
              today={today}
              loading={todayLoading}
              error={todayError}
              onDetails={onDetails}
            />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
