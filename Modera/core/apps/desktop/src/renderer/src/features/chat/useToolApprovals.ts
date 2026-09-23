import { useEffect, useRef, useState } from "react";
import type { ToolApprovalRequest } from "@modera/contracts";
export function useToolApprovals() {
  const [requests, setRequests] = useState<readonly ToolApprovalRequest[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const version = ++revision.current;
      try {
        const next = await window.modera.approvals.list();
        if (!stopped && version === revision.current) setRequests(next);
      } catch (cause) {
        if (!stopped) setError(String(cause));
      } finally {
        if (!stopped) timer = setTimeout(() => void poll(), 700);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  async function resolve(
    id: string,
    allow: boolean,
    remember = false,
  ): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await window.modera.approvals.resolve(id, allow, remember);
      revision.current++;
      setRequests((items) => items.filter((item) => item.id !== id));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }
  return { requests, error, busy, resolve };
}
