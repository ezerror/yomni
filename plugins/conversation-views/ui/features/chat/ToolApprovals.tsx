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
  return scope && scope.sessionId === props.sessionId ? (
    <ToolApprovalList
      {...props}
      approvals={scope.approvals}
      liveCalls={scope.liveCalls}
    />
  ) : (
    <StandaloneToolApprovals {...props} />
  );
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
}: ToolApprovalsProps & {
  approvals: ReturnType<typeof useToolApprovals>;
  liveCalls?: readonly ToolCall[];
}) {
  const { t, i18n } = useTranslation("core");
  const label = useToolLabel();
  const region = useRef<HTMLElement>(null);
  const current = requests.find((request) => request.sessionId === sessionId);
  const locale = i18n.language.startsWith("zh") ? "zh" : "en";
  const command = current ? nativeCommandDetails(current.call) : undefined;
  const patchRequest =
    current?.call.name === "cli.fileChange" ? current.call : undefined;
  const livePatch =
    patchRequest && liveCalls?.find((call) => call.id === patchRequest.id);
  const streamedFiles = livePatch ? codexFileChanges(livePatch) : [];
  const files =
    !streamedFiles.length && patchRequest
      ? codexFileChanges(patchRequest)
      : streamedFiles;
  const args = current?.call.input;
  const hasArgs =
    args != null && (typeof args !== "object" || Object.keys(args).length > 0);
  const reason = projectField(current?.call.input, "reason");
  const grantRoot = projectField(patchRequest?.input, "grantRoot");
  const preview = current?.call.approvalPreview;
  const versionName = projectField(preview, "name");
  const versionSource = projectField(preview, "source");
  const versionUri = projectField(preview, "uri");
  const versionDescription = projectField(preview, "description");
  const contentApproval =
    projectField(preview, "kind") === "content-version" &&
    typeof versionName === "string" &&
    typeof versionSource === "string";
  const projectEdit = current?.rememberKind === "workspace";
  const changes =
    projectField(preview, "files") ?? projectField(preview, "changes");
  const fileCount =
    files.length || (Array.isArray(changes) ? changes.length : 0);
  const fileTitle =
    fileCount <= 1 && projectField(preview, "beforeHash") === null
      ? locale === "zh"
        ? "允许创建这个文件吗？"
        : "Allow creating this file?"
      : fileCount > 1
        ? locale === "zh"
          ? "允许修改这 " + fileCount + " 个文件吗？"
          : "Allow changes to " + fileCount + " files?"
        : locale === "zh"
          ? "允许修改这个文件吗？"
          : "Allow changes to this file?";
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
          key={current.id}
          regionRef={region}
          title={locale === "zh" ? "请求权限" : "Permission request"}
          {...(projectEdit || patchRequest
            ? {
                contextLabel: [
                  projectEdit &&
                    (locale === "zh" ? "当前项目" : "Current project"),
                  (patchRequest
                    ? cliToolPresentation(current.call.name, locale === "zh")
                        ?.label
                    : undefined) ?? label(current.call.name, current.title),
                ]
                  .filter(Boolean)
                  .join(" · "),
              }
            : {})}
          warning={
            preview || patchRequest || command?.command || !hasArgs
              ? ""
              : t("tools.inlineWarning")
          }
          tool={
            projectEdit || (patchRequest && files.length)
              ? fileTitle
              : ((command?.command || patchRequest
                  ? cliToolPresentation(current.call.name, locale === "zh")
                      ?.label
                  : undefined) ?? label(current.call.name, current.title))
          }
          busy={busy}
          onApprove={() => void resolve(current, true)}
          onDeny={() => void resolve(current, false)}
          {...(current.rememberScope
            ? {
                rememberHint: current.rememberVersion
                  ? locale === "zh"
                    ? "仅记住当前内容版本。"
                    : "Remember only this version."
                  : current.rememberKind === "workspace"
                    ? locale === "zh"
                      ? "始终允许仅限此项目内的普通文件编辑。"
                      : "Always allow covers ordinary file edits with this tool in this project."
                    : current.rememberKind === "command"
                      ? locale === "zh"
                        ? "仅记住相同目录中的这条命令。"
                        : "Remember only this command in this directory."
                      : current.rememberKind === "origin"
                        ? (locale === "zh"
                            ? "仅记住此站点"
                            : "Remember this origin only") +
                          " · " +
                          current.rememberTarget
                        : current.rememberKind === "exact"
                          ? locale === "zh"
                            ? "仅记住参数相同的请求。"
                            : "Remember only requests with the same arguments."
                          : t(`tools.remember.${current.rememberScope}`),
                onAlwaysApprove: () => void resolve(current, true, true),
                alwaysLabel: current.rememberVersion
                  ? t("tools.allowVersion")
                  : locale === "zh"
                    ? "确认始终允许"
                    : "Always allow",
              }
            : {})}
        >
          <PluginApproval
            key={current.id}
            request={current}
            fallback={
              command?.command ? (
                <AgentConsoleResult
                  command={command.command}
                  {...(command.cwd ? { cwd: command.cwd } : {})}
                  {...(typeof reason === "string"
                    ? { description: reason }
                    : {})}
                />
              ) : patchRequest ? (
                <>
                  {typeof reason === "string" && reason && <p>{reason}</p>}
                  {typeof grantRoot === "string" && grantRoot && (
                    <p>{t("tools.approvalWriteScope", { path: grantRoot })}</p>
                  )}
                  {files.length ? (
                    <div
                      className="tool-approval-file-changes"
                      role="region"
                      aria-label={t("tools.approvalFileChanges")}
                      tabIndex={0}
                    >
                      <AgentFileChange
                        value={{ files, approval: true }}
                        locale={locale}
                        paginate
                      />
                    </div>
                  ) : (
                    <p role="status">{t("tools.approvalChangesPending")}</p>
                  )}
                </>
              ) : contentApproval ? (
                <>
                  <strong>
                    {versionName} · {versionSource}
                  </strong>
                  {typeof versionDescription === "string" && (
                    <p>{versionDescription}</p>
                  )}
                  {typeof versionUri === "string" && <code>{versionUri}</code>}
                </>
              ) : !hasArgs ? null : (
                <>
                  <label>{t("tools.arguments")}</label>
                  <pre>{JSON.stringify(current.call.input, null, 2)}</pre>
                </>
              )
            }
          />
          {error && <p role="alert">{error}</p>}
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
