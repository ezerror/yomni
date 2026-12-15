import { useTranslation } from "react-i18next";
import { applicationServices } from "@yomni/plugin-sdk/application-clients";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ToolApprovalRequest } from "@yomni/contracts";
export function useToolApprovals() {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [decisions, setDecisions] = useState<
    readonly {
      sessionId: string;
      callId: string;
      action: "once" | "remember" | "deny";
    }[]
  >([]);
  const [requests, setRequests] = useState<readonly ToolApprovalRequest[]>([]);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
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
          setReadError("");
          // Requests are immutable for their lifetime. Keep the shared snapshot on unchanged polls.
          setRequests((current) =>
            current.length === next.length &&
            current.every((request, index) => request.id === next[index]?.id)
              ? current
              : next,
          );
        }
      } catch {
        if (!stopped)
          setReadError(
            zh
              ? "无法读取待审批操作，请检查工具服务。"
              : "Check the tools service to reload pending approvals.",
          );
      } finally {
        if (!stopped) timer = setTimeout(() => void poll(), 700);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [zh]);
  const resolve = useCallback(
    async (
      request: ToolApprovalRequest,
      allow: boolean,
      remember = false,
    ): Promise<void> => {
      const id = request.id;
      setBusy(true);
      setError("");
      try {
        await applicationServices().tools.resolveApproval(id, allow, remember);
        // Keep recent UI receipts only, without retaining tool inputs or previews.
        setDecisions((previous) => [
          ...previous.slice(-99),
          {
            sessionId: request.sessionId,
            callId: request.call.id,
            action: allow ? (remember ? "remember" : "once") : "deny",
          },
        ]);
        revision.current++;
        setRequests((items) => items.filter((item) => item.id !== id));
      } catch {
        setError(
          zh
            ? "操作未完成，请检查审批状态后重试。"
            : "Check whether the request is still pending and try again.",
        );
      } finally {
        setBusy(false);
      }
    },
    [zh],
  );
  return useMemo(
    () => ({ requests, decisions, error: error || readError, busy, resolve }),
    [requests, decisions, error, readError, busy, resolve],
  );
}
