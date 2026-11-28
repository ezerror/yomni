import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { ToolCall } from "@yomni/contracts";
import { useToolApprovals } from "./useToolApprovals";

export const ToolApprovalContext = createContext<{
  sessionId: string | undefined;
  liveCalls: readonly ToolCall[];
  approvals: ReturnType<typeof useToolApprovals>;
} | undefined>(undefined);

const PendingToolCalls = createContext<ReadonlySet<string> | undefined>(undefined);

export function ToolApprovalScope({ sessionId, liveCalls, children }: {
  sessionId: string | undefined;
  liveCalls: readonly ToolCall[];
  children: ReactNode;
}) {
  const approvals = useToolApprovals();
  const pendingCallIds = useMemo(() => new Set(approvals.requests
    .filter((request) => request.sessionId === sessionId)
    .map((request) => request.call.id)), [approvals.requests, sessionId]);

  return (
    <ToolApprovalContext.Provider value={{ sessionId, approvals, liveCalls }}>
      <PendingToolCalls.Provider value={pendingCallIds}>
        {children}
      </PendingToolCalls.Provider>
    </ToolApprovalContext.Provider>
  );
}

export function usePendingToolCalls() {
  return useContext(PendingToolCalls);
}
