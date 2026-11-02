import { useEffect, useRef } from "react";
import { AgentToolApproval } from "@anypal/ui/agent-activity";
import { useTranslation } from "react-i18next";
import { useToolApprovals } from "./useToolApprovals";
import "./tools.css";
import { PluginApproval } from "../plugin-ui/PluginApproval";
import { useToolLabel } from "../plugin-ui/useToolLabel";

/** Approvals belong to their conversation, not an application-wide overlay. */
export function ToolApprovals({
  sessionId,
  onPendingChange,
  onWaitingChange,
}: {
  sessionId?: string;
  onPendingChange: () => void;
  onWaitingChange?: (waiting: boolean) => void;
}): React.JSX.Element | null {
  const { t } = useTranslation("core");
  const label = useToolLabel();
  const region = useRef<HTMLElement>(null);
  const { requests, error, busy, resolve } = useToolApprovals();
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
