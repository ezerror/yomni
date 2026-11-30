import { useContext, useEffect, useRef } from "react";
import { AgentToolApproval } from "@yomni/ui/agent-activity";
import { AgentConsoleResult, AgentFileChange } from "@yomni/ui";
import type { ToolCall } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { useToolApprovals } from "./useToolApprovals";
import "./tools.css";
import { PluginApproval } from "@yomni/ui-runtime";
import { useToolLabel } from "@yomni/ui-runtime";
import { ToolApprovalContext } from "./ToolApprovalScope";
import { nativeCommandDetails } from "./commandDisplay";
import { cliToolPresentation } from "./cliToolPresentation";
import { projectField } from "./toolPresentation";
import { codexFileChanges } from "./codex-file-changes";

interface ToolApprovalsProps {
  sessionId?: string;
  onPendingChange: () => void;
  onWaitingChange?: (waiting: boolean) => void;
}

/** The transcript and approval buttons use the same snapshot when they share a conversation. */
export function ToolApprovals(props: ToolApprovalsProps) {
  const scope = useContext(ToolApprovalContext);
  return scope && scope.sessionId === props.sessionId
    ? <ToolApprovalList {...props} approvals={scope.approvals} liveCalls={scope.liveCalls} />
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
  liveCalls,
}: ToolApprovalsProps & { approvals: ReturnType<typeof useToolApprovals>; liveCalls?: readonly ToolCall[] }) {
  const { t, i18n } = useTranslation("core");
  const label = useToolLabel();
  const region = useRef<HTMLElement>(null);
  const current = requests.find((request) => request.sessionId === sessionId);
  const locale = i18n.language.startsWith("zh") ? "zh" : "en";
  const command = current ? nativeCommandDetails(current.call) : undefined;
  const patchRequest = current?.call.name === "cli.fileChange" ? current.call : undefined;
  const livePatch = patchRequest && liveCalls?.find((call) => call.id === patchRequest.id);
  const streamedFiles = livePatch ? codexFileChanges(livePatch) : [];
  const files = !streamedFiles.length && patchRequest ? codexFileChanges(patchRequest) : streamedFiles;
  const reason = projectField(current?.call.input, "reason");
  const grantRoot = projectField(patchRequest?.input, "grantRoot");
  const preview = current?.call.approvalPreview;
  const versionName = projectField(preview, "name");
  const versionSource = projectField(preview, "source");
  const versionUri = projectField(preview, "uri");
  const versionDescription = projectField(preview, "description");
  const contentApproval = projectField(preview, "kind") === "content-version" &&
    typeof versionName === "string" && typeof versionSource === "string";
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
          tool={
            (command?.command || patchRequest
              ? cliToolPresentation(current.call.name, locale === "zh")?.label
              : undefined) ?? label(current.call.name, current.title)
          }
          busy={busy}
          onApprove={() => void resolve(current.id, true)}
          onDeny={() => void resolve(current.id, false)}
          {...(current.rememberScope
            ? {
                onAlwaysApprove: () => void resolve(current.id, true, true),
                alwaysLabel: t(current.rememberVersion ? "tools.allowVersion" : "tools.allowAlways"),
              }
            : {})}
        >
          <PluginApproval
            key={current.id}
            request={current}
            fallback={command?.command ? (
              <AgentConsoleResult
                command={command.command}
                {...(command.cwd ? { cwd: command.cwd } : {})}
                {...(typeof reason === "string" ? { description: reason } : {})}
              />
            ) : patchRequest ? (
              <>
                {typeof reason === "string" && reason && <p>{reason}</p>}
                {typeof grantRoot === "string" && grantRoot && <p>{t("tools.approvalWriteScope", { path: grantRoot })}</p>}
                {files.length ? (
                  <div className="tool-approval-file-changes" role="region" aria-label={t("tools.approvalFileChanges")} tabIndex={0}>
                    <AgentFileChange value={{ files }} locale={locale} paginate />
                  </div>
                ) : <p role="status">{t("tools.approvalChangesPending")}</p>}
              </>
            ) : contentApproval ? (
              <>
                <strong>{versionName} · {versionSource}</strong>
                {typeof versionDescription === "string" && <p>{versionDescription}</p>}
                {typeof versionUri === "string" && <code>{versionUri}</code>}
              </>
            ) : (
              <>
                <label>{t("tools.arguments")}</label>
                <pre>{JSON.stringify(current.call.input, null, 2)}</pre>
              </>
            )}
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
