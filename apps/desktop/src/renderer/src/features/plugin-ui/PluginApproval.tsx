import type { ToolApprovalRequest } from "@anypal/contracts";
import { ToolPresentationSlot } from "./ToolPresentationSlot";
/** The host owns approval buttons; registered contributions only supply content. */
export function PluginApproval({
  request,
  fallback,
}: {
  request: ToolApprovalRequest;
  fallback: React.ReactNode;
}) {
  return (
    <ToolPresentationSlot
      phase="approval"
      callId={request.id}
      fallback={fallback}
    />
  );
}
