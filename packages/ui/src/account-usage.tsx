import { useEffect, useId, useState } from "react";
import type { ModelAccountStatus, ModelQuotaWindow } from "@yomni/contracts";
import type { ModelProviderUsage } from "@yomni/contracts/model-endpoint";
import { BarChart3, ArrowUpRight } from "lucide-react";
import type { CSSProperties } from "react";
import { Tide } from "./workspace-motion.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { History, RefreshCw, ChevronRight } from "./icons.js";
import { ModelButton } from "./model-controls.js";
import { Tooltip } from "./tooltip.js";
import { Dialog } from "./dialog.js";

function resetLabel(timestamp: number | undefined, now: number, zh: boolean) {
  if (!timestamp) return "—";
  const minutes = Math.ceil((timestamp - now) / 60000);
  if (minutes <= 0) return zh ? "待刷新" : "Refresh due";
  const days = Math.floor(minutes / 1440),
    hours = Math.floor((minutes % 1440) / 60),
    rest = minutes % 60;
  return days
    ? zh
      ? `${days}天 ${hours}小时`
      : `${days}d ${hours}h`
    : hours
      ? zh
        ? `${hours}小时 ${rest}分`
        : `${hours}h ${rest}m`
      : zh
        ? `${rest}分`
        : `${rest}m`;
}
function quotaLabel(value: ModelQuotaWindow, zh: boolean) {
  return value.id === "limit_month_code"
    ? zh
      ? "月度代码"
      : "Monthly code"
    : ["limit_month_total", "monthly"].includes(value.id)
      ? zh
        ? "月度"
        : "Monthly"
      : value.minutes === 10080
        ? zh
          ? "周限额"
          : "Weekly"
        : value.minutes === 300
          ? zh
            ? "5 小时"
            : "5 hours"
          : value.minutes
            ? `${value.minutes / 60} h`
            : zh
              ? "额度"
              : "Quota";
}
export function StudioMeter({
  value,
  busy,
  label,
}: {
  value: number | undefined;
  busy?: boolean | undefined;
  label: string;
}) {
  const n = value === undefined ? undefined : Math.max(0, Math.min(100, value));
  return (
    <div
      className="studio-meter"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={n}
      aria-busy={busy}
    >
      {Array.from({ length: 72 }, (_, i) => (
        <i
          key={i}
          data-filled={n !== undefined && i / 72 < n / 100}
          style={{ "--delay": i * 12 + "ms" } as CSSProperties}
        />
      ))}
    </div>
  );
}

function QuotaSummary({
  value,
  now,
  zh,
  busy,
}: {
  value: ModelQuotaWindow;
  now: number;
  zh: boolean;
  busy?: boolean | undefined;
}) {
  const n = Number.isFinite(value.remainingPercent)
    ? Math.min(100, Math.max(0, value.remainingPercent))
    : undefined;
  const label = quotaLabel(value, zh),
    reset = value.resetsAt;
  const time = resetLabel(reset, now, zh).replace(/(\d)(天|小时|分)/g, "$1 $2");
  return (
    <div className="studio-quota" data-low={n !== undefined && n <= 20}>
      <div>
        <b>{label}</b>
        {reset !== undefined && (
          <Tooltip
            content={new Date(reset).toLocaleString(zh ? "zh-CN" : "en")}
          >
            <time tabIndex={0} dateTime={new Date(reset).toISOString()}>
              {reset <= now ? time : zh ? time + "后重置" : "Resets in " + time}
            </time>
          </Tooltip>
        )}
        <strong>
          {n ?? "—"}
          {n !== undefined && <small>%</small>}
        </strong>
        <span>{zh ? "剩余" : "left"}</span>
      </div>
      <StudioMeter
        label={zh ? label + "剩余" : label + " remaining"}
        value={n}
        busy={busy}
      />
    </div>
  );
}

export function QuotaRow({
  value,
  now,
  zh,
  compact = false,
}: {
  value: ModelQuotaWindow;
  now: number;
  zh: boolean;
  compact?: boolean;
}) {
  const id = useId().replaceAll(":", "");
  const patternId = `quota-stripes-${id}`;
  const maskId = `quota-mask-${id}`;
  const label = quotaLabel(value, zh);
  const expired = value.resetsAt !== undefined && value.resetsAt <= now;
  const remaining = Number.isFinite(value.remainingPercent)
    ? Math.max(0, Math.min(100, value.remainingPercent))
    : undefined;
  return (
    <div
      className="yomni-account-quota-row"
      data-low={(remaining !== undefined && remaining <= 20) || undefined}
    >
      <div className="yomni-account-quota-heading">
        <span>{label}</span>
        <span className="yomni-account-quota-remaining">
          {zh ? "剩余" : "Left"}{" "}
          <strong>
            {remaining === undefined ? "—" : `${Math.round(remaining)}%`}
          </strong>
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={zh ? `${label}剩余` : `${label} remaining`}
        aria-valuenow={remaining}
        aria-valuemin={0}
        aria-valuemax={100}
        className="yomni-account-quota-track"
        data-expired={expired || undefined}
      >
        <svg width="100%" height="16" aria-hidden="true">
          <defs>
            <pattern
              id={patternId}
              width={compact ? 5 : 6}
              height="16"
              patternUnits="userSpaceOnUse"
            >
              <rect width="3" height="16" rx="1.5" fill="white" />
            </pattern>
            <mask id={maskId}>
              <rect width="100%" height="16" fill={`url(#${patternId})`} />
            </mask>
          </defs>
          <g mask={`url(#${maskId})`}>
            <rect
              width="100%"
              height="16"
              className="yomni-account-quota-empty"
            />
            <rect
              width={`${remaining ?? 0}%`}
              height="16"
              className="yomni-account-quota-fill"
            />
          </g>
        </svg>
      </div>
      {value.resetsAt !== undefined && (
        <Tooltip
          content={new Date(value.resetsAt).toLocaleString(zh ? "zh-CN" : "en")}
        >
          <time
            className="yomni-account-reset"
            dateTime={new Date(value.resetsAt).toISOString()}
            tabIndex={0}
          >
            <History size={12} aria-hidden="true" />
            {expired
              ? resetLabel(value.resetsAt, now, zh)
              : zh
                ? `${resetLabel(value.resetsAt, now, zh)}后重置`
                : `Resets in ${resetLabel(value.resetsAt, now, zh)}`}
          </time>
        </Tooltip>
      )}
    </div>
  );
}
export function AccountUsage({
  overview,
  status,
  connected,
  busy,
  onRefresh,
  resetCredits,
  compact = false,
  locale = "en",
}: {
  overview?: { name: string; brand: string; enabled: boolean };
  compact?: boolean;
  status?: ModelAccountStatus | undefined;

  connected: boolean;
  busy?: boolean | undefined;
  onRefresh(): void;
  resetCredits?:
    | {
        label: string;
        expiresAt(date: string): string;
        cardExpiresAt?(date: string): string;
        cardGrantedAt?(date: string): string;
        noExpiry?: string;
        missingDetails?(count: number): string;
        action?: import("react").ReactNode;
        feedback?: import("react").ReactNode;
      }
    | undefined;
  locale?: "en" | "zh";
}) {
  const zh = locale === "zh";
  const [showCards, setShowCards] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const signedIn =
    connected && status?.state !== "signed-out" && status?.error !== "auth";
  const stale = !!status?.observedAt && now - status.observedAt > 180000;
  const windows = [...(status?.windows ?? [])].sort(
    (a, b) => (b.minutes ?? 0) - (a.minutes ?? 0),
  );
  const resetSummary = status?.resetCredits;
  const resetCards = resetSummary?.cards ?? [];
  const missingResetCards = Math.max(
    0,
    (resetSummary?.availableCount ?? 0) - resetCards.length,
  );
  const formatResetDate = (date: number) =>
    new Intl.DateTimeFormat(zh ? "zh-CN" : "en", {
      dateStyle: "medium",
      timeStyle: "short",
    })
      .format(date)
      .replace(/([年月日])/g, " $1 ")
      .replace(/  +/g, " ");
  const plan = [status?.product, status?.plan?.replaceAll("_", " ")]
    .filter(Boolean)
    .join(" · ");
  const refreshLabel = zh ? "刷新账户信息" : "Refresh account";
  const resetTitle = zh ? "额度重置卡" : "Quota reset cards";
  const resetTicket = (
    expires: number | null | undefined,
    granted?: number | undefined,
    index = 0,
  ) => (
    <section className="studio-ticket-row" key={index}>
      <div className="studio-ticket">
        <Tide live ribbon />
        <h2>{plan || overview?.name}</h2>
        <p>
          {windows.some((w) => w.minutes === 10080)
            ? zh
              ? "周限额重置 · 1 次"
              : "One weekly quota reset"
            : zh
              ? "额度重置 · 1 次"
              : "One quota reset"}
        </p>
      </div>
      {expires !== undefined && (
        <div className="studio-ticket-time">
          <span>{zh ? "到期时间" : "Expires"}</span>
          {expires === null
            ? (resetCredits?.noExpiry ?? (zh ? "无到期时间" : "No expiry"))
            : formatResetDate(expires)}
        </div>
      )}
      {granted !== undefined && (
        <div className="studio-ticket-time">
          <span>{zh ? "获得时间" : "Granted"}</span>
          {formatResetDate(granted)}
        </div>
      )}
    </section>
  );
  const credit = status?.credits;
  const identity = status?.identity;
  const lastRead = status?.observedAt
    ? new Date(status.observedAt).toLocaleTimeString(zh ? "zh-CN" : "en", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
  const accountView = overview && (
    <>
      <div className="studio-identity">
        <div className="studio-emblem">
          <ModelBrandIcon model={overview.brand} size={33} />
        </div>
        <div className="studio-id">
          <h2>
            {overview.name}
            {plan && <small>{plan}</small>}
          </h2>
          <p
            data-status={
              !overview.enabled
                ? "disabled"
                : signedIn
                  ? "connected"
                  : "signed-out"
            }
          >
            {identity && <span>{identity}</span>}
            <i data-connected={signedIn && overview.enabled} />
            {!overview.enabled
              ? zh
                ? "已停用"
                : "Disabled"
              : signedIn
                ? zh
                  ? "已登录"
                  : "Signed in"
                : zh
                  ? "未登录"
                  : "Signed out"}
          </p>
        </div>
        <Tooltip
          content={
            lastRead
              ? refreshLabel +
                " · " +
                (zh ? "上次读取 " : "Last read ") +
                lastRead
              : refreshLabel
          }
        >
          <button
            type="button"
            className="studio-refresh"
            aria-label={refreshLabel}
            disabled={busy}
            aria-busy={busy}
            onClick={onRefresh}
          >
            <RefreshCw size={15} />
          </button>
        </Tooltip>
      </div>
      <div className="studio-measure">
        {windows.map((value) => (
          <QuotaSummary key={value.id} {...{ value, now, zh, busy }} />
        ))}
        {(credit || (signedIn && resetCredits && resetSummary)) && (
          <footer>
            {credit && (
              <div className="yomni-account-credits">
                {credit.unlimited ? (
                  zh ? (
                    "Credits 不限量"
                  ) : (
                    "Unlimited credits"
                  )
                ) : (
                  <>
                    <span>{zh ? "余额" : "Balance"}</span>
                    {credit.balance ?? "—"} credits
                    {credit.hasCredits === false && (
                      <>
                        <em />
                        <span>{zh ? "已耗尽" : "Exhausted"}</span>
                      </>
                    )}
                  </>
                )}
              </div>
            )}
            {signedIn && resetCredits && resetSummary && (
              <button
                type="button"
                aria-haspopup="dialog"
                className="studio-reset-link"
                onClick={() => setShowCards(true)}
              >
                {zh ? "重置卡" : "Reset cards"} · {resetSummary.availableCount}
                <ChevronRight size={13} />
              </button>
            )}
          </footer>
        )}
        {signedIn && resetCredits && resetSummary && showCards && (
          <Dialog
            open
            className="studio-reset-dialog yomni-dialog-studio"
            title={resetTitle}
            onOpenChange={(v) => setShowCards(v)}
          >
            {resetCards.map((card, i) =>
              resetTicket(card.expiresAt, card.grantedAt, i),
            )}
            {!resetCards.length &&
              resetSummary.availableCount > 0 &&
              resetSummary.nextExpiresAt &&
              resetTicket(resetSummary.nextExpiresAt)}
            {!resetSummary.availableCount && (
              <span>{zh ? "暂无可用重置卡" : "No reset cards available"}</span>
            )}
            {missingResetCards > 0 && resetCredits.missingDetails && (
              <small>{resetCredits.missingDetails(missingResetCards)}</small>
            )}
            {resetCredits.action && (
              <div
                className="studio-redeem"
                onClick={(e) => {
                  if ((e.target as Element).closest("button:not(:disabled)"))
                    setShowCards(false);
                }}
              >
                {resetCredits.action}
              </div>
            )}
          </Dialog>
        )}
        {!resetSummary && resetCredits?.action}
        {resetCredits?.feedback}
      </div>
    </>
  );
  const cardList = resetCredits && resetCards.length > 0 && (
    <ul className="yomni-account-reset-card-list">
      {resetCards.map(({ expiresAt, grantedAt }, index) => (
        <li key={index}>
          <span>
            {expiresAt === null
              ? (resetCredits.noExpiry ?? (zh ? "无到期时间" : "No expiry"))
              : (resetCredits.cardExpiresAt ?? resetCredits.expiresAt)(
                  formatResetDate(expiresAt),
                )}
          </span>
          {grantedAt && resetCredits.cardGrantedAt && (
            <small>
              {resetCredits.cardGrantedAt(formatResetDate(grantedAt))}
            </small>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <section
      className={
        overview ? "yomni-account-usage studio-account" : "yomni-account-usage"
      }
      aria-label={zh ? "订阅账户" : "Subscription account"}
    >
      {overview ? (
        accountView
      ) : (
        <>
          <header>
            {status?.avatarUrl && (
              <img
                className="yomni-account-avatar"
                src={status.avatarUrl}
                alt=""
                referrerPolicy="no-referrer"
                onError={(event) => {
                  event.currentTarget.style.display = "none";
                }}
              />
            )}
            <div className="yomni-account-identity">
              <strong>
                {status?.identity ??
                  (signedIn
                    ? zh
                      ? "订阅账户"
                      : "Subscription account"
                    : zh
                      ? "未登录"
                      : "Signed out")}
              </strong>
              <span
                className="yomni-account-connection-state"
                data-connected={signedIn}
              >
                {signedIn
                  ? zh
                    ? "已登录"
                    : "Signed in"
                  : zh
                    ? "需要登录"
                    : "Sign-in required"}
              </span>
            </div>
            {status?.product && (
              <span className="yomni-account-product">{status.product}</span>
            )}
            {status?.plan && (
              <span className="yomni-account-plan">
                {status.plan.replaceAll("_", " ")}
              </span>
            )}
            <ModelButton
              variant="quiet"
              size="icon"
              aria-label={zh ? "刷新账户信息" : "Refresh account"}
              title={zh ? "刷新账户信息" : "Refresh account"}
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={onRefresh}
            >
              <RefreshCw size={14} aria-hidden />
            </ModelButton>
          </header>
          {!!windows.length && (
            <div className="yomni-account-quota">
              {windows.map((value) => (
                <QuotaRow key={value.id} {...{ value, now, zh }} />
              ))}
            </div>
          )}
          {status?.credits && (
            <div className="yomni-account-credits">
              {status.credits.unlimited ? (
                zh ? (
                  "Credits 不限量"
                ) : (
                  "Unlimited credits"
                )
              ) : (
                <>
                  {zh ? "余额" : "Balance"}{" "}
                  <strong>{status.credits.balance ?? "—"}</strong> credits
                  {status.credits.hasCredits === false && (
                    <span>{zh ? "余额已耗尽" : "No credits remaining"}</span>
                  )}
                </>
              )}
            </div>
          )}
          {signedIn &&
            resetCredits &&
            (resetSummary || resetCredits.feedback) && (
              <div className="yomni-account-reset-credits">
                {resetSummary && (
                  <>
                    <div className="yomni-account-reset-credits-row">
                      <div>
                        {compact && resetCards.length ? (
                          <ModelButton
                            variant="quiet"
                            size="small"
                            onClick={() => setShowCards(true)}
                          >
                            {resetCredits.label} · {resetSummary.availableCount}{" "}
                            ›
                          </ModelButton>
                        ) : (
                          <>
                            {resetCredits.label}{" "}
                            <strong>{resetSummary.availableCount}</strong>
                          </>
                        )}
                        {resetCards.length === 0 &&
                          resetSummary.nextExpiresAt && (
                            <small>
                              {resetCredits.expiresAt(
                                formatResetDate(resetSummary.nextExpiresAt),
                              )}
                            </small>
                          )}
                      </div>
                      {resetCredits.action}
                    </div>
                    {compact
                      ? showCards &&
                        cardList && (
                          <Dialog
                            open
                            title={resetCredits.label}
                            onOpenChange={setShowCards}
                            size="compact"
                          >
                            {cardList}
                          </Dialog>
                        )
                      : cardList}
                    {missingResetCards > 0 && resetCredits.missingDetails && (
                      <small className="yomni-account-reset-missing">
                        {resetCredits.missingDetails(missingResetCards)}
                      </small>
                    )}
                  </>
                )}
                {resetCredits.feedback}
              </div>
            )}
        </>
      )}
      {!!status?.pools?.length && (
        <details className="yomni-account-pools">
          <summary>{zh ? "模型额度" : "Model quotas"}</summary>
          {status.pools.map((pool) => (
            <div key={pool.id}>
              <h4>{pool.label ?? (zh ? "独立额度" : "Separate quota")}</h4>
              <div className="yomni-account-quota">
                {pool.windows.map((value) => (
                  <QuotaRow key={value.id} {...{ value, now, zh }} />
                ))}
              </div>
            </div>
          ))}
        </details>
      )}
      {!windows.length && !status?.credits && (
        <span className="yomni-account-empty" role="status">
          {busy
            ? zh
              ? "正在读取…"
              : "Loading…"
            : status?.state === "unsupported"
              ? zh
                ? "提供商未提供额度查询"
                : "Quota lookup unavailable for this provider"
              : status?.error === "auth"
                ? zh
                  ? "请重新登录后刷新"
                  : "Sign in again, then refresh"
                : zh
                  ? "额度暂不可用，请刷新"
                  : "Quota unavailable. Refresh to retry."}
        </span>
      )}
      {((stale && !overview) ||
        (status?.state === "unavailable" && !!windows.length)) && (
        <span className="yomni-account-stale" role="status">
          {zh ? "上次读取" : "Last read"}{" "}
          {new Date(status?.observedAt ?? 0).toLocaleTimeString(
            zh ? "zh-CN" : "en",
            { hour: "2-digit", minute: "2-digit" },
          )}
        </span>
      )}
    </section>
  );
}

/** Provider-owned balances and API allowances; independent of subscription identity. */
export function formatProviderBalance(
  amount: string,
  currency: string,
  locale: "en" | "zh",
) {
  return new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(amount));
}

export function ProviderUsageCard({
  value,
  busy,
  locale = "en",
  onRefresh,
  onOpenDashboard,
  compact = false,
}: {
  value?: ModelProviderUsage | undefined;
  busy?: boolean | undefined;
  locale?: "en" | "zh";
  onRefresh(): void;
  onOpenDashboard?(url: string): void;
  compact?: boolean;
}) {
  const zh = locale === "zh";
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!value || value.state === "unsupported") return;
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, [value?.state]);
  if (!value || value.state === "unsupported") return null;
  const errors = zh
    ? {
        auth: "密钥已失效，请编辑连接设置。",
        network: "无法获取用量，请稍后重试。",
        "rate-limited": "请求过于频繁，请稍后重试。",
        "invalid-response": "提供商未返回有效用量，请稍后重试。",
        "no-credentials": "请在连接设置中填写 API 密钥。",
      }
    : {
        auth: "Key rejected. Edit connection settings.",
        network: "Could not load usage. Try again.",
        "rate-limited": "Too many requests. Try again shortly.",
        "invalid-response": "Provider returned invalid usage. Try again.",
        "no-credentials": "Add an API key in connection settings.",
      };
  const money = (amount: string, currency: string) =>
    formatProviderBalance(amount, currency, locale);
  return (
    <section
      className={`yomni-provider-usage${compact ? " yomni-provider-usage-compact" : ""}`}
      data-kind={value.balances?.length ? "balance" : "allowance"}
      aria-label={zh ? "提供商用量" : "Provider usage"}
      aria-busy={busy}
    >
      <header>
        <span>
          {value.balances
            ? zh
              ? "账户余额"
              : "Balance"
            : value.account || value.noPlan
              ? zh
                ? "套餐额度"
                : "Allowance"
              : zh
                ? "用量"
                : "Usage"}
        </span>
        {value.account?.plan && (
          <span className="yomni-account-plan">{value.account.plan}</span>
        )}
        <ModelButton
          variant="quiet"
          size="icon"
          disabled={busy}
          aria-busy={busy || undefined}
          aria-label={zh ? "刷新用量" : "Refresh usage"}
          title={zh ? "刷新用量" : "Refresh usage"}
          onClick={onRefresh}
        >
          <RefreshCw size={14} aria-hidden />
        </ModelButton>
      </header>
      {value.state === "ready" &&
        value.balances?.map((balance) => (
          <div key={balance.currency} className="yomni-provider-balance">
            <Tooltip
              content={`${zh ? "充值" : "Paid"} ${money(balance.toppedUp, balance.currency)} · ${zh ? "赠送" : "Granted"} ${money(balance.granted, balance.currency)}`}
            >
              <strong tabIndex={compact ? 0 : undefined}>
                {money(balance.total, balance.currency)}
              </strong>
            </Tooltip>
            {!compact && (
              <span>
                {zh ? "充值" : "Paid"}{" "}
                {money(balance.toppedUp, balance.currency)}
                <i>·</i>
                {zh ? "赠送" : "Granted"}{" "}
                {money(balance.granted, balance.currency)}
              </span>
            )}
          </div>
        ))}
      {!!value.account?.windows.length && (
        <div className="yomni-account-quota">
          {value.account.windows.map((window) => (
            <QuotaRow key={window.id} value={window} now={now} zh={zh} />
          ))}
        </div>
      )}
      {value.state === "ready" &&
        !value.balances?.length &&
        !value.account?.windows.length && (
          <p>
            {value.noPlan
              ? zh
                ? "未开通套餐"
                : "No active plan"
              : zh
                ? "暂无用量数据"
                : "No usage data"}
          </p>
        )}
      {value.available === false && (
        <p>
          {zh
            ? "余额不足，请打开用量页查看。"
            : "Insufficient balance. Open usage to review."}
        </p>
      )}
      {(value.state === "unavailable" || value.stale) && (
        <p role="status">
          {value.stale ? (zh ? "数据未更新 · " : "Last known usage · ") : ""}
          {errors[value.error ?? "network"]}
        </p>
      )}
      {value.dashboardUrl && (
        <ModelButton
          variant="quiet"
          size="small"
          className="yomni-provider-dashboard"
          asChild
        >
          <a
            href={value.dashboardUrl}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => {
              if (onOpenDashboard) {
                event.preventDefault();
                onOpenDashboard(value.dashboardUrl!);
              }
            }}
          >
            <BarChart3 size={14} />
            <span>
              {compact
                ? zh
                  ? "用量"
                  : "Usage"
                : zh
                  ? `打开 ${value.providerName ?? ""} 用量页`
                  : `Open ${value.providerName ?? ""} usage`}
            </span>
            <ArrowUpRight size={13} />
          </a>
        </ModelButton>
      )}
    </section>
  );
}
