import { applicationServices } from "@yomni/plugin-sdk/application-clients";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ToolApprovalRequest } from "@yomni/contracts";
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
        const next = await applicationServices()
          .tools.approvals()
          .then((snapshot) => snapshot.pending);
        if (!stopped && version === revision.current) {
          // Requests are immutable for their lifetime. Keep the shared snapshot on unchanged polls.
          setRequests((current) => current.length === next.length &&
            current.every((request, index) => request.id === next[index]?.id) ? current : next);
        }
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
  const resolve = useCallback(async (
    id: string,
    allow: boolean,
    remember = false,
  ): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      await applicationServices().tools.resolveApproval(id, allow, remember);
      revision.current++;
      setRequests((items) => items.filter((item) => item.id !== id));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }, []);
  return useMemo(() => ({ requests, error, busy, resolve }), [requests, error, busy, resolve]);
}
