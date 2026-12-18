import { approvalFeed } from "./approval-feed";
import { useTranslation } from "react-i18next";
import { applicationServices } from "@yomni/plugin-sdk/application-clients";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ToolApprovalRequest } from "@yomni/contracts";
export function useToolApprovals() {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [requests, setRequests] = useState<readonly ToolApprovalRequest[]>([]);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => approvalFeed(applicationServices().tools).subscribe((next, failed) => {
    setRequests(next);
    setReadError(!failed ? "" : zh
      ? "无法读取待审批操作，请检查工具服务。"
      : "Check the tools service to reload pending approvals.");
  }), [zh]);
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
        approvalFeed(applicationServices().tools).resolved(id);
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
    () => ({ requests, error: error || readError, busy, resolve }),
    [requests, error, readError, busy, resolve],
  );
}
