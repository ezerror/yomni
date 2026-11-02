import { workbenchServices } from "../../services";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ApprovalMode } from "@anypal/contracts";
import { approvalModeState } from "./approval-mode-state";

const eventName = "pal.approval-mode-changed";

export function useApprovalMode() {
  const mode = useSyncExternalStore(
    approvalModeState.subscribe,
    approvalModeState.getSnapshot,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmFull, setConfirmFull] = useState(false);
  useEffect(() => {
    let active = true;
    void approvalModeState
      .refresh(() =>
        workbenchServices()
          .tools.approvals()
          .then((snapshot) => snapshot.mode),
      )
      .catch((e) => {
        if (active) setError(String(e));
      });
    const changed = (event: Event) =>
      approvalModeState.set((event as CustomEvent<ApprovalMode>).detail);
    window.addEventListener(eventName, changed);
    return () => {
      active = false;
      window.removeEventListener(eventName, changed);
    };
  }, []);
  async function update(value: ApprovalMode) {
    if (value === "full" && mode !== "full") {
      setConfirmFull(true);
      return;
    }
    await persist(value);
  }
  async function persist(value: ApprovalMode) {
    setBusy(true);
    setError("");
    try {
      await workbenchServices().tools.setApprovalMode(value);
      approvalModeState.set(value);
      setConfirmFull(false);
      window.dispatchEvent(new CustomEvent(eventName, { detail: value }));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return {
    mode,
    busy,
    error,
    update,
    confirmFull,
    cancelFull: () => setConfirmFull(false),
    approveFull: () => persist("full"),
  };
}
