import {
  useApplicationServices,
  observeServiceEvents,
} from "@yomni/plugin-sdk/application-clients";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApprovalMode, RememberedToolApproval } from "@yomni/contracts";

/** The public tool owner remains authoritative across every mounted menu and settings page. */
export function useApprovalMode(
  onRemembered?: (items: readonly RememberedToolApproval[]) => void,
) {
  const { tools } = useApplicationServices();
  const { i18n } = useTranslation();
  const [mode, setMode] = useState<ApprovalMode>("ask");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmFull, setConfirmFull] = useState(false);
  const alive = useRef(false);
  const revision = useRef(0);
  const failure = useCallback(
    () =>
      i18n.language.startsWith("zh")
        ? "无法读取或保存批准模式，请重新打开后重试。"
        : "Could not read or save the approval mode. Reopen this view and try again.",
    [i18n.language],
  );
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const current = ++revision.current;
      try {
        const snapshot = await tools
          .withScope(signal ? { signal } : {})
          .approvals();
        if (alive.current && current === revision.current) {
          setMode(snapshot.mode);
          onRemembered?.(snapshot.remembered);
          setReady(true);
          setError("");
        }
      } catch {
        if (alive.current && current === revision.current) setError(failure());
      }
    },
    [tools, failure, onRemembered],
  );
  useLayoutEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    const stop = observeServiceEvents(
      (signal) => tools.withScope({ signal }).changes(),
      () => void refresh(controller.signal),
    );
    void refresh(controller.signal);
    return () => {
      alive.current = false;
      ++revision.current;
      controller.abort();
      stop();
    };
  }, [tools, refresh]);
  const persist = async (value: ApprovalMode) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await tools.setApprovalMode(value);
      await refresh();
      if (alive.current) setConfirmFull(false);
    } catch {
      if (alive.current) setError(failure());
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return {
    mode,
    ready,
    busy,
    error,
    confirmFull,
    update: async (value: ApprovalMode) => {
      if (value === "full" && mode !== "full") setConfirmFull(true);
      else await persist(value);
    },
    cancelFull: () => setConfirmFull(false),
    approveFull: () => persist("full"),
  };
}
