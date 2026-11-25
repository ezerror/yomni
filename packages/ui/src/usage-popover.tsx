import { useEffect, useState } from "react";
import { Popover } from "radix-ui";
import type { ModelAccountStatus } from "@yomni/contracts";
import { QuotaRow } from "./account-usage.js";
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
    quotas: "Subscription limits",
    noQuotas: "No subscription limits available.",
    quotaError: "Couldn't load subscription limits. Try refreshing.",
    quotaStale: "Showing the last available limits. Try refreshing.",
    signIn: "Sign in again in Model settings to see limits.",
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
    quotas: "订阅额度",
    noQuotas: "暂无可显示的订阅额度。",
    quotaError: "无法读取订阅额度，请刷新重试。",
    quotaStale: "当前显示上次获取的额度，请刷新重试。",
    signIn: "请在模型设置中重新登录，查看订阅额度。",
    loading: "正在加载…",
    today: "今日 Yomni 用量",
    total: "Token 总量",
    input: "输入",
    output: "输出",
    usageError: "无法读取今日用量，请刷新重试。",
  },
};

export function UsagePopover({
  locale = "en",
  open,
  onOpenChange,
  accounts,
  accountsLoading,
  accountsError,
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
  const busy = accountsLoading || todayLoading;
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
              aria-busy={accountsLoading}
            >
              {accounts?.map(({ id, vendor, label, status }) => {
                const name = status.product || vendor;
                const needsLogin =
                  status.state === "signed-out" || status.error === "auth";
                return (
                  <section key={id} className="yomni-usage-account">
                    <header>
                      <ModelBrandIcon model={vendor} size={20} />
                      <strong>{name}</strong>
                      {status.plan && (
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
                    {status.windows.map((window) => (
                      <QuotaRow
                        key={window.id}
                        value={window}
                        now={now}
                        zh={locale === "zh"}
                        compact
                      />
                    ))}
                    {needsLogin ? (
                      <span className="yomni-usage-notice">{copy.signIn}</span>
                    ) : status.state === "unavailable" ? (
                      <span className="yomni-usage-notice">
                        {status.windows.length
                          ? copy.quotaStale
                          : copy.quotaError}
                      </span>
                    ) : null}
                  </section>
                );
              })}
              {accountsError || !accounts?.length ? (
                <span className="yomni-usage-notice" role="status">
                  {accountsError
                    ? copy.quotaError
                    : accountsLoading
                      ? copy.loading
                      : copy.noQuotas}
                </span>
              ) : null}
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
