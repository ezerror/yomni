import { useEffect, useState } from "react";
import type { ApprovalMode } from "@modera/contracts";

const eventName = "modera:approval-mode-changed";

export function useApprovalMode() {
  const [mode, setMode] = useState<ApprovalMode>("ask");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void window.modera.approvals.mode().then(value => { if (active) setMode(value); })
      .catch(e => { if (active) setError(String(e)); });
    const changed = (event: Event) => setMode((event as CustomEvent<ApprovalMode>).detail);
    window.addEventListener(eventName, changed);
    return () => { active = false; window.removeEventListener(eventName, changed); };
  }, []);
  async function update(value: ApprovalMode) {
    setBusy(true);
    setError("");
    try {
      await window.modera.approvals.setMode(value);
      setMode(value);
      window.dispatchEvent(new CustomEvent(eventName, { detail: value }));
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return { mode, busy, error, update };
}
