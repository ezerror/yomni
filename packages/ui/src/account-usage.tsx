import { useEffect, useState } from "react";
import type { ModelAccountStatus, ModelQuotaWindow } from "@yomni/contracts";
import { RefreshCw } from "./icons.js";
import { ModelButton } from "./model-controls.js";
import { Tooltip } from "./tooltip.js";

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
function QuotaRow({
  value,
  now,
  zh,
}: {
  value: ModelQuotaWindow;
  now: number;
  zh: boolean;
}) {
  const label =
    value.minutes === 10080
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
  const expired = value.resetsAt !== undefined && value.resetsAt <= now;
  return (
    <div className="yomni-account-quota-row">
      <span>{label}</span>
      <div
        role="progressbar"
        aria-label={zh ? `${label}剩余` : `${label} remaining`}
        aria-valuenow={value.remainingPercent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="yomni-account-quota-track"
        data-expired={expired || undefined}
      >
        <span
          style={{
            width: `${Math.max(0, Math.min(100, value.remainingPercent))}%`,
          }}
        />
      </div>
      <strong>{Math.round(value.remainingPercent)}%</strong>
      <Tooltip
        content={
          value.resetsAt
            ? new Date(value.resetsAt).toLocaleString(zh ? "zh-CN" : "en")
            : zh
              ? "未返回重置时间"
              : "Reset time unavailable"
        }
      >
        <span className="yomni-account-reset">
          {resetLabel(value.resetsAt, now, zh)}
        </span>
      </Tooltip>
    </div>
  );
}
export function AccountUsage({
  status,
  connected,
  busy,
  onRefresh,
  locale = "en",
}: {
  status?: ModelAccountStatus | undefined;
  connected: boolean;
  busy?: boolean | undefined;
  onRefresh(): void;
  locale?: "en" | "zh";
}) {
  const zh = locale === "zh";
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
  return (
    <section
      className="yomni-account-usage"
      aria-label={zh ? "订阅账户" : "Subscription account"}
    >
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
          disabled={busy}
          loading={busy}
          onClick={onRefresh}
        >
          <RefreshCw size={14} />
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
      {!!status?.pools?.length && (
        <details className="yomni-account-pools">
          <summary>{zh ? "模型额度" : "Model quotas"}</summary>
          {status.pools.map((pool) => (
            <div key={pool.id}>
              <h4>{pool.label ?? (zh ? "独立额度" : "Separate quota")}</h4>
              {pool.windows.map((value) => (
                <QuotaRow key={value.id} {...{ value, now, zh }} />
              ))}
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
      {(stale || (status?.state === "unavailable" && !!windows.length)) && (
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
