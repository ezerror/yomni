import { useEffect, useRef } from "react";
import { ShieldAlert } from "lucide-react";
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
        <section
          className="tool-approval"
          ref={region}
          role="region"
          aria-label={t("tools.approval")}
        >
          <header>
            <ShieldAlert size={16} />
            <div>
              <strong>{t("tools.approval")}</strong>
              <p>{t("tools.inlineWarning")}</p>
            </div>
          </header>
          <div className="tool-approval-body">
            <label>{t("tools.name")}</label>
            <code title={current.call.name}>
              {label(current.call.name, current.title)}
            </code>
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
            <footer>
              <button
                className="approval-deny"
                disabled={busy}
                onClick={() => void resolve(current.id, false)}
              >
                {t("tools.deny")}
              </button>
              <button
                className="approval-allow"
                disabled={busy}
                onClick={() => void resolve(current.id, true)}
              >
                {t("tools.allow")}
              </button>
              {current.rememberScope && (
                <button
                  className="approval-always"
                  disabled={busy}
                  onClick={() => void resolve(current.id, true, true)}
                >
                  {t("tools.allowAlways")}
                </button>
              )}
            </footer>
          </div>
        </section>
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
