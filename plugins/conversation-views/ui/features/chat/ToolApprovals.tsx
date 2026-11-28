import { useContext, useEffect, useRef } from "react";
import { AgentToolApproval } from "@yomni/ui/agent-activity";
import { useTranslation } from "react-i18next";
import { useToolApprovals } from "./useToolApprovals";
import "./tools.css";
import { PluginApproval } from "@yomni/ui-runtime";
import { useToolLabel } from "@yomni/ui-runtime";
import { ToolApprovalContext } from "./ToolApprovalScope";

interface ToolApprovalsProps {
  sessionId?: string;
  onPendingChange: () => void;
  onWaitingChange?: (waiting: boolean) => void;
}

/** The transcript and approval buttons use the same snapshot when they share a conversation. */
export function ToolApprovals(props: ToolApprovalsProps) {
  const scope = useContext(ToolApprovalContext);
  return scope && scope.sessionId === props.sessionId
    ? <ToolApprovalList {...props} approvals={scope.approvals} />
    : <StandaloneToolApprovals {...props} />;
}

function StandaloneToolApprovals(props: ToolApprovalsProps) {
  return <ToolApprovalList {...props} approvals={useToolApprovals()} />;
}

function ToolApprovalList({
  sessionId,
  onPendingChange,
  onWaitingChange,
  approvals: { requests, error, busy, resolve },
}: ToolApprovalsProps & { approvals: ReturnType<typeof useToolApprovals> }) {
  const { t } = useTranslation("core");
  const label = useToolLabel();
  const region = useRef<HTMLElement>(null);
  const current = requests.find((request) => request.sessionId === sessionId);
  const otherCount = requests.filter(
    (request) => request.sessionId !== sessionId,
  ).length;
  useEffect(() => {
    onWaitingChange?.(!!current);
  }, [current?.id, onWaitingChange]);
  useEffect(() => {
    onPendingChange();
    const observer = new ResizeObserver(onPendingChange);
    if (region.current) observer.observe(region.current);
    return () => observer.disconnect();
  }, [current?.id, onPendingChange]);
  return (
    <>
      {current && (
        <AgentToolApproval
          regionRef={region}
          title={t("tools.approval")}
          warning={t("tools.inlineWarning")}
          tool={label(current.call.name, current.title)}
          busy={busy}
          onApprove={() => void resolve(current.id, true)}
          onDeny={() => void resolve(current.id, false)}
          {...(current.rememberScope
            ? {
                onAlwaysApprove: () => void resolve(current.id, true, true),
                alwaysLabel: t("tools.allowAlways"),
              }
            : {})}
        >
          <PluginApproval
            key={current.id}
            request={current}
            fallback={
              <>
                <label>{t("tools.arguments")}</label>
                <pre>{JSON.stringify(current.call.input, null, 2)}</pre>
              </>
            }
          />
          {error && <p role="alert">{error}</p>}
          {current.rememberScope && (
            <p className="approval-scope">
              {t(`tools.remember.${current.rememberScope}`)}
            </p>
          )}
        </AgentToolApproval>
      )}
      {!!otherCount && (
        <p className="approval-other" role="status">
          {t("tools.otherPending", { count: otherCount })}
        </p>
      )}
      {!current && error && (
        <p className="tool-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
