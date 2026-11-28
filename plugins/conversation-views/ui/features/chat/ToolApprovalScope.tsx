import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useToolApprovals } from "./useToolApprovals";

export const ToolApprovalContext = createContext<{
  sessionId: string | undefined;
  approvals: ReturnType<typeof useToolApprovals>;
} | undefined>(undefined);

const PendingToolCalls = createContext<ReadonlySet<string> | undefined>(undefined);

export function ToolApprovalScope({ sessionId, children }: {
  sessionId: string | undefined;
  children: ReactNode;
}) {
  const approvals = useToolApprovals();
  const pendingCallIds = useMemo(() => new Set(approvals.requests
    .filter((request) => request.sessionId === sessionId)
    .map((request) => request.call.id)), [approvals.requests, sessionId]);

  return (
    <ToolApprovalContext.Provider value={{ sessionId, approvals }}>
      <PendingToolCalls.Provider value={pendingCallIds}>
        {children}
      </PendingToolCalls.Provider>
    </ToolApprovalContext.Provider>
  );
}

export function usePendingToolCalls() {
  return useContext(PendingToolCalls);
}
