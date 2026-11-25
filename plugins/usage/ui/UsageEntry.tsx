import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";
import type { ModelAccountStatus, PluginFrontendApi } from "@yomni/contracts";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import {
  UsagePopover,
  type UsageQuotaAccount,
  type UsageToday,
} from "@yomni/ui";
import { dayKey, type DailyUsage } from "../src/statistics";

type Result<T> = { value?: T; loading: boolean; error: boolean };

const unavailable = (): ModelAccountStatus => ({
  state: "unavailable",
  observedAt: Date.now(),
  windows: [],
  error: "network",
});

export default function UsageEntry({
  api,
  onSettings,
}: {
  api: Pick<PluginFrontendApi, "command"> & { signal: AbortSignal };
  onSettings(section: string): void;
}) {
  const { i18n } = useTranslation("core");
  const { accounts: accountService } = useApplicationServices();
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<Result<UsageQuotaAccount[]>>({
    loading: false,
    error: false,
  });
  const [today, setToday] = useState<Result<UsageToday>>({
    loading: false,
    error: false,
  });
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  function load(forceRefresh: boolean) {
    request.current?.abort();
    request.current = new AbortController();
    const signal = AbortSignal.any([request.current.signal, api.signal]);

    function read<T>(
      fetchValue: () => Promise<T>,
      update: Dispatch<SetStateAction<Result<T>>>,
    ) {
      update((previous) => ({ ...previous, loading: true, error: false }));
      void fetchValue().then(
        (value) => {
          if (!signal.aborted) update({ value, loading: false, error: false });
        },
        () => {
          if (!signal.aborted)
            update((previous) => ({
              ...previous,
              loading: false,
              error: true,
            }));
        },
      );
    }

    read(async () => {
      const providers = await accountService.list({ signal });
      const connected = providers.flatMap(({ accounts }) =>
        accounts.filter((account) => account.enabled && account.connected),
      );
      const rows = await Promise.all(
        connected.map(async (account) => ({
          id: account.id,
          vendor: account.vendorName,
          label: account.label,
          status: await accountService
            .usage(account.id, forceRefresh, { signal })
            .catch(unavailable),
        })),
      );
      return rows.filter(({ status }) => status.state !== "unsupported");
    }, setAccounts);

    read(async () => {
      const { daily } = await api.command.execute<{ daily: DailyUsage[] }>(
        "yomni.usage.snapshot",
        {},
      );
      const date = dayKey(new Date().toISOString());
      return (
        daily.find((entry) => entry.date === date) ?? {
          tokens: 0,
          inputTokens: 0,
          outputTokens: 0,
        }
      );
    }, setToday);
  }

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) load(false);
    else request.current?.abort();
  }

  return (
    <UsagePopover
      locale={i18n.language.startsWith("zh") ? "zh" : "en"}
      open={open}
      onOpenChange={changeOpen}
      accounts={accounts.value}
      accountsLoading={accounts.loading}
      accountsError={accounts.error}
      today={today.value}
      todayLoading={today.loading}
      todayError={today.error}
      onRefresh={() => load(true)}
      onDetails={() => {
        changeOpen(false);
        onSettings("plugin:yomni.usage");
      }}
    />
  );
}
