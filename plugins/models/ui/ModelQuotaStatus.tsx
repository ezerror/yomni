import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelAccountStatus } from "@yomni/contracts";
import {
  observeServiceEvents,
  useApplicationServices,
} from "@yomni/plugin-sdk/application-clients";
import { AccountUsage } from "@yomni/ui/account-usage";
import { ModelBrandIcon, PopoverMorph, StatusBarButton } from "@yomni/ui";
import { RefreshCw } from "@yomni/ui/icons";
import { selectQuotaAccount } from "./model-quota-account";

const refreshInterval = 5 * 60_000;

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

export function ModelQuotaStatus({
  profileId,
  remoteWorkspace,
}: {
  profileId?: string;
  remoteWorkspace?: boolean;
}) {
  return (
    <QuotaForProfile
      key={JSON.stringify([profileId, !!remoteWorkspace])}
      profileId={profileId}
      remoteWorkspace={!!remoteWorkspace}
    />
  );
}

function QuotaForProfile({
  profileId,
  remoteWorkspace,
}: {
  profileId: string | undefined;
  remoteWorkspace: boolean;
}) {
  const services = useApplicationServices();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [source, setSource] = useState<"cli" | "account">();
  const activeTarget = useRef("");
  const [status, setStatus] = useState<ModelAccountStatus>();
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    function selectTarget(kind?: "cli" | "account", id?: string) {
      const target = kind ? `${kind}:${id}` : "";
      if (target !== activeTarget.current) {
        activeTarget.current = target;
        setStatus(undefined);
        setOpen(false);
      }
      setSource(kind);
    }
    async function read() {
      if (reading) return;
      reading = true;
      let supported = false;
      try {
        const profile = profileId
          ? (await services.models.list()).find((item) => item.id === profileId)
          : undefined;
        controller.signal.throwIfAborted();
        const connection = profile?.connection;
        if (connection?.kind === "agent" && connection.adapterId === "codex") {
          supported = true;
          selectTarget("cli", connection.instanceId);
          if (remoteWorkspace) {
            setStatus({
              state: "unsupported",
              observedAt: Date.now(),
              windows: [],
            });
            return;
          }
          setBusy(true);
          const saved = (await services.connections.list()).find(
            (item) => item.id === connection.instanceId,
          )?.inspection?.status;
          controller.signal.throwIfAborted();
          const quota =
            !refresh && saved && Date.now() - saved.observedAt < refreshInterval
              ? saved
              : (await services.connections.inspect(connection.instanceId))
                  .status;
          if (!controller.signal.aborted) setStatus(quota);
          return;
        }
        const providers = await services.accounts.list();
        controller.signal.throwIfAborted();
        const account = selectQuotaAccount(
          providers,
          connection?.kind === "account" ? connection.accountId : undefined,
        );
        if (!account) {
          selectTarget();
          return;
        }
        supported = true;
        selectTarget("account", account.id);
        setBusy(true);
        const quota = await services.accounts.usage(account.id, refresh > 0);
        if (!controller.signal.aborted) setStatus(quota);
      } catch {
        if (supported && !controller.signal.aborted)
          setStatus((previous) => ({
            observedAt: 0,
            windows: [],
            ...previous,
            state: "unavailable",
          }));
      } finally {
        reading = false;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    void read();
    const stopObservingAccounts = observeServiceEvents(
      (signal) => services.accounts.subscribe({ signal }),
      () => void read(),
    );
    const timer = window.setInterval(() => {
      if (!document.hidden) void read();
    }, refreshInterval);
    return () => {
      controller.abort();
      stopObservingAccounts();
      window.clearInterval(timer);
    };
  }, [profileId, refresh, remoteWorkspace, services]);

  useEffect(() => {
    if (!source) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [source]);

  if (!source) return null;
  const quota =
    status?.state === "ready"
      ? status.windows.reduce<(typeof status.windows)[number] | undefined>(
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
  const title = source === "cli" ? "Codex" : "ChatGPT";
  const usedLabel = zh ? "已用" : "Used";
  const unavailable = zh ? "额度不可用" : "Quota unavailable";
  const label = `${title} · ${used ? `${usedLabel} ${used}${reset ? ` · ${reset}` : ""}` : unavailable}`;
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
        <ModelBrandIcon model="openai" size={13} />
        {used ? (
          <>
            {usedLabel} {used} {reset}
          </>
        ) : (
          <>
            {title} {busy ? "…" : "—"}
          </>
        )}
      </StatusBarButton>
      {!(source === "cli" && remoteWorkspace) && (
        <StatusBarButton
          label={zh ? "刷新额度" : "Refresh quota"}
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
        className="yomni-status-bar-popover"
      >
        {source === "cli" && remoteWorkspace ? (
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
            locale={zh ? "zh" : "en"}
            onRefresh={reload}
          />
        )}
      </PopoverMorph>
    </>
  );
}
