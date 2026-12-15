import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { ToolCall } from "@yomni/contracts";
import { useToolApprovals } from "./useToolApprovals";

export const ToolApprovalContext = createContext<{
  sessionId: string | undefined;
  liveCalls: readonly ToolCall[];
  approvals: ReturnType<typeof useToolApprovals>;
} | undefined>(undefined);

const PendingToolCalls = createContext<ReadonlySet<string> | undefined>(undefined);
const ToolApprovalRequests = createContext<ReturnType<typeof useToolApprovals> | undefined>(undefined);

type ScopeProps = {
  sessionId: string | undefined;
  liveCalls: readonly ToolCall[];
  children: ReactNode;
};

export function ToolApprovalScope(props: ScopeProps) {
  const approvals = useToolApprovals();
  return (
    <ToolApprovalRequests.Provider value={approvals}>
      <ToolApprovalSessionScope {...props} />
    </ToolApprovalRequests.Provider>
  );
}

export function ToolApprovalSessionScope({ sessionId, liveCalls, children }: ScopeProps) {
  const approvals = useContext(ToolApprovalRequests);
  const pendingCallIds = useMemo(() => new Set(approvals?.requests
    .filter((request) => request.sessionId === sessionId)
    .map((request) => request.call.id)), [approvals?.requests, sessionId]);
  const scope = useMemo(
    () => approvals ? { sessionId, approvals, liveCalls } : undefined,
    [sessionId, approvals, liveCalls],
  );

  return (
    <ToolApprovalContext.Provider value={scope}>
      <PendingToolCalls.Provider value={pendingCallIds}>
        {children}
      </PendingToolCalls.Provider>
    </ToolApprovalContext.Provider>
  );
}

export function usePendingToolCalls() {
  return useContext(PendingToolCalls);
}

export function useDecisionReceipts(sessionId?: string) {
  const scope=useContext(ToolApprovalContext);
  const decisions=scope?.approvals.decisions;
  const id=sessionId??scope?.sessionId;
  return useMemo(() => new Map(decisions?.filter(item=>item.sessionId===id)
    .map(item=>[item.callId,item.action] as const)),[decisions,id]);
}
