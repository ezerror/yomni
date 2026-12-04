import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelAccountStatus } from "@yomni/contracts";
import type { ModelProviderUsage } from "@yomni/contracts/model-endpoint";
import {
  observeServiceEvents,
  useApplicationServices,
} from "@yomni/plugin-sdk/application-clients";
import {
  AccountUsage,
  formatProviderBalance,
  ProviderUsageCard,
} from "@yomni/ui/account-usage";
import { ModelBrandIcon, PopoverMorph, StatusBarButton } from "@yomni/ui";
import { usePagePreparation } from "@yomni/ui-runtime";
import { RefreshCw } from "@yomni/ui/icons";
import {
  selectCodexQuotaConnection,
  selectQuotaAccount,
} from "./model-quota-account";
import "./model-quota-status.css";

const refreshInterval = 5 * 60_000;
type QuotaSource = "cli" | "account" | "api";

function remainingTime(timestamp: number, now: number, locale: string) {
  const minutes = Math.max(0, Math.ceil((timestamp - now) / 60_000));
  const unit = minutes >= 1440 ? "day" : minutes >= 60 ? "hour" : "minute";
  const primary = Math.floor(
    minutes / { day: 1440, hour: 60, minute: 1 }[unit],
  );
  const format = (value: number, unit: string) =>
    new Intl.NumberFormat(locale, {
      style: "unit",
      unit,
      unitDisplay: "narrow",
    }).format(value);
  const hours = Math.floor((minutes % 1440) / 60);
  return unit === "day" && hours
    ? `${format(primary, unit)} ${format(hours, "hour")}`
    : format(primary, unit);
}

type QuotaStatusProps = {
  profileId?: string;
  remoteWorkspace?: boolean;
};

export function ModelQuotaStatus({
  profileId,
  remoteWorkspace,
}: QuotaStatusProps) {
  return (
    <QuotaForProfile
      kind="subscription"
      profileId={profileId}
      remoteWorkspace={!!remoteWorkspace}
    />
  );
}

export function ModelApiUsageStatus({
  profileId,
  remoteWorkspace,
}: QuotaStatusProps) {
  if (!profileId) return null;
  return (
    <QuotaForProfile
      key={profileId}
      kind="api"
      profileId={profileId}
      remoteWorkspace={!!remoteWorkspace}
    />
  );
}

function QuotaForProfile({
  kind,
  profileId,
  remoteWorkspace,
}: {
  kind: "subscription" | "api";
  profileId: string | undefined;
  remoteWorkspace: boolean;
}) {
  const services = useApplicationServices();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const locale = zh ? "zh" : "en";
  const [source, setSource] = useState<QuotaSource>();
  const activeTarget = useRef("");
  const [status, setStatus] = useState<ModelAccountStatus>();
  const [apiUsage, setApiUsage] = useState<ModelProviderUsage>();
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const handledRefresh = useRef(0);
  const [now, setNow] = useState(Date.now);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const targetKey = JSON.stringify([kind, profileId, remoteWorkspace]);
  const [settledTarget, setSettledTarget] = useState<string>();
  usePagePreparation(settledTarget !== targetKey);

  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    function selectTarget(kind?: QuotaSource, id?: string) {
      const target = kind ? `${kind}:${id}` : "";
      if (target !== activeTarget.current) {
        activeTarget.current = target;
        setStatus(undefined);
        setApiUsage(undefined);
        setOpen(false);
      }
      setSource(kind);
    }
    async function read() {
      if (reading) return;
      reading = true;
      const forceRefresh = handledRefresh.current !== refresh;
      handledRefresh.current = refresh;
      let readingSource: QuotaSource | undefined;
      try {
        const profile = profileId
          ? (await services.models.list()).find((item) => item.id === profileId)
          : undefined;
        controller.signal.throwIfAborted();
        const connection = profile?.connection;
        if (kind === "api") {
          if (!profile?.enabled || (connection && connection.kind !== "api")) {
            selectTarget();
            return;
          }
          readingSource = "api";
          selectTarget("api", `${profile.id}:${profile.updatedAt}`);
          setBusy(true);
          const usage = await services.models.accountUsage(
            profile,
            forceRefresh,
            { signal: controller.signal },
          );
          if (!controller.signal.aborted) {
            if (usage.state === "unsupported") selectTarget();
            else setApiUsage(usage);
          }
          return;
        }

        const selectedCodexId =
          connection?.kind === "agent" && connection.adapterId === "codex"
            ? connection.instanceId
            : undefined;
        if (!selectedCodexId) {
          const providers = await services.accounts.list();
          controller.signal.throwIfAborted();
          const account = selectQuotaAccount(
            providers,
            connection?.kind === "account" ? connection.accountId : undefined,
          );
          if (account) {
            readingSource = "account";
            selectTarget("account", account.id);
            setBusy(true);
            const quota = await services.accounts.usage(
              account.id,
              forceRefresh,
            );
            if (!controller.signal.aborted) setStatus(quota);
            return;
          }
        }
        if (remoteWorkspace) {
          selectTarget(selectedCodexId ? "cli" : undefined, selectedCodexId);
          if (selectedCodexId) {
            setStatus({
              state: "unsupported",
              observedAt: Date.now(),
              windows: [],
            });
          }
          return;
        }

        const connections = await services.connections.list();
        controller.signal.throwIfAborted();
        const codex = selectedCodexId
          ? connections.find((item) => item.id === selectedCodexId)
          : selectCodexQuotaConnection(connections);
        const codexId = selectedCodexId ?? codex?.id;
        if (!codexId) {
          selectTarget();
          return;
        }
        readingSource = "cli";
        selectTarget("cli", codexId);
        setBusy(true);
        const saved = codex?.inspection;
        const inspection =
          !forceRefresh &&
          saved?.status &&
          Date.now() - saved.status.observedAt < refreshInterval
            ? saved
            : await services.connections.inspect(codexId);
        if (!controller.signal.aborted) {
          if (!selectedCodexId && inspection.account.state !== "connected")
            selectTarget();
          else setStatus(inspection.status);
        }
      } catch {
        if (!controller.signal.aborted) {
          if (readingSource === "api")
            setApiUsage(
              (previous) =>
                previous && {
                  ...previous,
                  stale: previous.state === "ready",
                  error: "network",
                },
            );
          else if (readingSource)
            setStatus((previous) => ({
              observedAt: 0,
              windows: [],
              ...previous,
              state: "unavailable",
            }));
        }
      } finally {
        reading = false;
        if (!controller.signal.aborted) {
          setBusy(false);
          setSettledTarget(targetKey);
        }
      }
    }
    void read();
    const stopObservingAccounts =
      kind === "subscription"
        ? observeServiceEvents(
            (signal) => services.accounts.subscribe({ signal }),
            () => void read(),
          )
        : undefined;
    const timer = window.setInterval(() => {
      if (!document.hidden) void read();
    }, refreshInterval);
    return () => {
      controller.abort();
      stopObservingAccounts?.();
      window.clearInterval(timer);
    };
  }, [kind, profileId, refresh, remoteWorkspace, services, targetKey]);

  useEffect(() => {
    if (!source) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [source]);

  if (!source || (source === "api" && !apiUsage)) return null;
  const quotaStatus = source === "api" ? apiUsage?.account : status;
  const quota =
    quotaStatus?.state === "ready"
      ? quotaStatus.windows.reduce<
          (typeof quotaStatus.windows)[number] | undefined
        >(
          (tightest, value) =>
            !tightest || value.remainingPercent < tightest.remainingPercent
              ? value
              : tightest,
          undefined,
        )
      : undefined;
  const used =
    quota &&
    new Intl.NumberFormat(i18n.language, { style: "percent" }).format(
      (100 - quota.remainingPercent) / 100,
    );
  const reset = quota?.resetsAt
    ? remainingTime(quota.resetsAt, now, i18n.language)
    : "";
  const title =
    source === "api"
      ? (apiUsage?.providerName ?? "API")
      : source === "cli"
        ? "Codex"
        : "ChatGPT";
  const usedLabel = zh ? "已用" : "Used";
  const balance =
    apiUsage?.state === "ready" ? apiUsage.balances?.[0] : undefined;
  const summary = balance
    ? `${zh ? "余额" : "Balance"} ${formatProviderBalance(balance.total, balance.currency, locale)}`
    : used && `${usedLabel} ${used}${reset ? ` ${reset}` : ""}`;
  const caption =
    summary && apiUsage?.stale
      ? `${zh ? "上次读取" : "Last read"} · ${summary}`
      : summary;
  const unavailable = apiUsage?.noPlan
    ? zh
      ? "未开通套餐"
      : "No active plan"
    : zh
      ? "额度不可用"
      : "Quota unavailable";
  const label = `${title} · ${caption ?? unavailable}`;
  const reload = () => {
    setBusy(true);
    setRefresh((value) => value + 1);
  };
  return (
    <>
      <StatusBarButton
        ref={setAnchor}
        label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ModelBrandIcon model={source === "api" ? title : "openai"} size={13} />
        {caption ?? `${title} ${busy ? "…" : "—"}`}
      </StatusBarButton>
      {!(source === "cli" && remoteWorkspace) && (
        <StatusBarButton
          label={
            source === "api"
              ? zh
                ? "刷新用量"
                : "Refresh usage"
              : zh
                ? "刷新额度"
                : "Refresh quota"
          }
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={reload}
        >
          <RefreshCw size={12} className="yomni-refresh-icon" aria-hidden />
        </StatusBarButton>
      )}
      <PopoverMorph
        open={open}
        onOpenChange={setOpen}
        anchor={anchor}
        placement="above-start"
        className={
          source === "api"
            ? "yomni-status-bar-popover model-quota-api-popover"
            : "yomni-status-bar-popover"
        }
      >
        {source === "api" ? (
          <ProviderUsageCard
            value={apiUsage}
            busy={busy}
            compact
            locale={locale}
            onRefresh={reload}
          />
        ) : source === "cli" && remoteWorkspace ? (
          <p>
            {zh
              ? "暂时无法读取远程 Codex 额度。"
              : "Remote Codex quota is unavailable."}
          </p>
        ) : (
          <AccountUsage
            status={status}
            connected={status?.state !== "signed-out"}
            busy={busy}
            locale={locale}
            onRefresh={reload}
          />
        )}
      </PopoverMorph>
    </>
  );
}
