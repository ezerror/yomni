import { ToolExecution } from "@yomni/ui/tool-execution";
import { AgentFileChange } from "@yomni/ui";
import { AgentConsoleResult } from "@yomni/ui/agent-tool-results";
import { AlertCircle } from "@yomni/ui/icons";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type {
  ChatMessage,
  SessionId,
  ToolCall,
  ToolDefinition,
  ToolPresentation,
} from "@yomni/contracts";
import {
  parsedResult,
  toolMetric,
  toolPlainText,
  toolResult,
  toolTarget,
} from "./toolPresentation";
import { ToolIcon } from "./ToolIcon";
import { ToolOutput } from "./ToolOutput";
import { compactCommandPreview, nativeCommandDetails } from "./commandDisplay";
import { cliMcpLabel } from "./cliToolPresentation";
import { codexFileChanges, codexFileChangeStats } from "./codex-file-changes";
import { isLocalImage, MarkdownImage } from "./MarkdownImage";
import type { ConversationFindMatch } from "./conversation-find-documents";
import { ToolSetupAction } from "./ToolSetupAction";
import { toolSetupSettingsTarget } from "./tool-setup";
import { conversationApi } from "../../app/conversation-api";
import { CliCommandActivity } from "./CliCommandActivity";
export type ToolState = "running" | "done" | "failed" | "interrupted";

export function ToolCard({
  call,
  message,
  sessionId,
  definition,
  icon,
  label,
  state,
  awaitingInput = false,
  awaitingApproval = false,
  compact = false,
  zh,
  open,
  revealDiff,
  onToggle,
  renderResult,
}: {
  call: ToolCall;
  message?: ChatMessage;
  sessionId?: string;
  definition?: ToolDefinition;
  icon?: ToolPresentation["icon"];
  label: string;
  state: ToolState;
  awaitingInput?: boolean;
  awaitingApproval?: boolean;
  compact?: boolean;
  zh: boolean;
  open: boolean;
  revealDiff?: Pick<ConversationFindMatch, "fileIndex" | "diffPage"> | undefined;
  onToggle: (value: boolean) => void;
  renderResult?: (fallback: React.ReactNode) => React.ReactNode;
}) {
  const { t } = useTranslation();
  const messageId = message?.id;
  const readOutput = useCallback(
    (offset: number, signal: AbortSignal) =>
      sessionId && messageId
        ? conversationApi.readToolOutput(sessionId as SessionId, messageId, offset, signal)
        : Promise.resolve(null),
    [sessionId, messageId],
  );
  const hasPagedOutput = message?.toolOutputLength !== undefined && Boolean(sessionId);
  const presentation = definition?.presentation;
  const nativeCommand = nativeCommandDetails(call, message);
  const nativeFiles = codexFileChanges(call);
  const command = nativeCommand?.command;
  const kind = nativeCommand ? "terminal" : nativeFiles.length === 1 ? "edit" : presentation?.kind;
  const output = nativeCommand ? nativeCommand.output : parsedResult(message);
  const imagePath = /^cli\.(imageView|view_image)$/.test(call.name)
    ? (call.input as { path?: unknown } | undefined)?.path : undefined;
  const metric = (compact && state === "done" && codexFileChangeStats(nativeFiles)) ||
    toolMetric(output, presentation, zh);
  const failure = state === "failed" ? toolResult(message) : undefined;
  const setup = failure && toolSetupSettingsTarget(call, message);
  const compactCommand = compact && !!nativeCommand;
  const mcpLabel = compact && !definition ? cliMcpLabel(call) : undefined;
  const commandLabel = compactCommand && state === "failed" && !setup && !failure?.approvalDeclined
    ? (zh ? "命令执行失败" : "Command failed")
    : label;
  const recordedOutcome = nativeCommand ? message?.commandOutcome : undefined;
  const exitCode = recordedOutcome?.exitCode;
  const reportedExit = compactCommand && state === "failed" && !setup && !failure?.approvalDeclined &&
    typeof exitCode === "number" && exitCode !== 0;
  const displayedOutcome = compactCommand ? (reportedExit ? { exitCode } : undefined) : recordedOutcome;
  const mcpStatus = failure?.mcpOutcome && t(`mcp.toolStatus.${failure.mcpOutcome}`);
  const status =
    state === "running"
      ? zh
        ? "执行中"
        : "Running"
      : state === "done"
        ? zh
          ? "已完成"
          : "Completed"
        : state === "failed"
          ? zh
            ? "执行失败"
            : "Failed"
          : zh
            ? "已中断"
            : "Interrupted";
  const streamingPreview =
    call.input &&
    typeof call.input === "object" &&
    "__streamingPreview" in call.input
      ? (call.input.__streamingPreview as {
          path?: string;
          text?: string;
          added?: number;
          removed?: number;
        })
      : undefined;
  const plainText = compact && state === "done" && !kind && !imagePath && !streamingPreview &&
    nativeFiles.length === 0 && (call.name.startsWith("cli.") || call.executionOrigin === "external-mcp")
    ? toolPlainText(output) : undefined;
  const target =
    (compact ? compactCommandPreview(call) : command?.split(/\r?\n/, 1)[0]) ??
    (nativeFiles.length === 1
      ? (nativeFiles[0]?.movePath ?? nativeFiles[0]?.path)
      : nativeFiles.length > 1
        ? zh ? `${nativeFiles.length} 个文件` : `${nativeFiles.length} files`
        : undefined) ??
    streamingPreview?.path ??
    toolTarget(call, message, presentation);
  const showCliCommand = compactCommand && command && target && !definition && !renderResult &&
    !awaitingApproval && !awaitingInput && (state !== "failed" || reportedExit);
  const consoleOutput = nativeCommand
    ? {
        ...nativeCommand,
        status: reportedExit
          ? `${zh ? "退出码" : "Exit code"} ${exitCode}`
          : state === "interrupted" || (state === "running" && !compactCommand)
            ? status
            : undefined,
      }
    : undefined;
  const executionOutput = compactCommand && recordedOutcome
    ? { output, commandOutcome: recordedOutcome }
    : state === "failed" && consoleOutput ? consoleOutput : output;
  const fallback = awaitingApproval ? null : consoleOutput ? (
    <AgentConsoleResult
      {...consoleOutput}
      cwd={compactCommand ? undefined : consoleOutput.cwd}
      status={showCliCommand ? undefined : consoleOutput.status}
      followOutput={state === "running"}
      readOutput={hasPagedOutput ? readOutput : undefined}
    />
  ) : plainText !== undefined ? (
    <div className="cli-tool-text-result">
      <div className="cli-tool-text-heading">{zh ? "纯文本" : "Plain text"}</div>
      <AgentConsoleResult output={plainText} readOutput={hasPagedOutput ? readOutput : undefined} />
    </div>
  ) : hasPagedOutput ? (
    <AgentConsoleResult output={message?.content} readOutput={readOutput} />
  ) : failure ? (
    <div className="tool-failure">
      <AlertCircle size={18} />
      <div>
        <strong>{mcpStatus || status}</strong>
        {failure.preview && <p>{failure.preview}</p>}
      </div>
    </div>
  ) : nativeFiles.length > 0 ? (
    <AgentFileChange
      value={{ status: state === "done" ? "applied" : state, files: nativeFiles }}
      locale={zh ? "zh" : "en"}
      paginate
      reveal={revealDiff}
    />
  ) : streamingPreview ? (
    <div className="tool-streaming-preview" role="status">
      <strong>{zh ? "正在准备工具调用" : "Preparing tool call"}</strong>
      {streamingPreview.path && <p>{streamingPreview.path}</p>}
      {streamingPreview.text && <pre>{streamingPreview.text}</pre>}
    </div>
  ) : open && state === "done" && typeof imagePath === "string" && isLocalImage(imagePath) ? (
    <MarkdownImage src={imagePath} alt={imagePath.split(/[\\/]/).at(-1)} />
  ) : message ? (
    <ToolOutput
      name={call.name}
      input={call.input}
      value={output}
      kind={presentation?.kind}
      zh={zh}
    />
  ) : (
    <div className={`tool-live-stage ${state}`} role="status">
      <div className="tool-live-orbit">
        <ToolIcon name={presentation?.icon ?? icon} size={24} />
      </div>
      <div>
        <strong>
          {state === "running"
            ? presentation?.kind === "question"
              ? zh
                ? "等待你的回答"
                : "Waiting for your answer"
              : status
            : status}
        </strong>
        <p>
          {state === "running"
            ? zh
              ? "工具仍在工作，结果返回后会自动更新"
              : "Results will appear when the tool finishes"
            : zh
              ? "本次调用没有返回结果"
              : "No result was returned"}
        </p>
      </div>
      {state === "running" && <span className="tool-elapsed">…</span>}
    </div>
  );
  const resultContent = (
    <>
      {renderResult ? renderResult(fallback) : fallback}
      {message?.images?.map((image, index) => (
        <img
          key={index}
          className="tool-image"
          style={
            presentation?.kind === "file" &&
            output &&
            typeof output === "object" &&
            "originalWidth" in output &&
            typeof output.originalWidth === "number"
              ? {
                  width: Math.min(output.originalWidth, 480),
                  maxWidth: "100%",
                  maxHeight: 300,
                  height: "auto",
                  margin: "10px 0 0",
                  objectFit: "contain",
                }
              : undefined
          }
          alt={zh ? "工具图片" : "Tool image"}
          src={`data:${image.mimeType};base64,${image.data}`}
        />
      ))}
    </>
  );
  if (showCliCommand) {
    return (
      <CliCommandActivity
        label={commandLabel}
        preview={target}
        status={consoleOutput?.status}
        state={state}
        open={open}
        onOpenChange={onToggle}
      >
        {resultContent}
      </CliCommandActivity>
    );
  }
  return (
    <ToolExecution
      name={call.name}
      {...(plainText !== undefined ? { className: "cli-tool-text-execution" } :
        reportedExit ? { className: "cli-command-exit-reported" } : {})}
      kind={kind}
      title={mcpLabel ?? commandLabel}
      target={mcpLabel ? "" : target}
      metric={compactCommand ? undefined : metric}
      commandOutcome={displayedOutcome}
      state={state}
      awaitingInput={awaitingInput}
      awaitingApproval={awaitingApproval}
      tone={presentation?.tone ?? "slate"}
      icon={<ToolIcon name={presentation?.icon ?? icon} size={15} />}
      locale={zh ? "zh" : "en"}
      input={streamingPreview ? {} : call.input}
      output={executionOutput}
      preserveDetailsOnFailure={!!nativeCommand || hasPagedOutput}
      error={setup
        ? zh
          ? "请登录工具的服务连接，然后手动重试请求。"
          : "Sign in to the tool’s service connection, then retry your request."
        : failure?.approvalDeclined
          ? zh ? "已拒绝，工具未执行。" : "Approval declined. The tool was not run."
          : undefined}
      failureDetails={setup ? (
        <ToolSetupAction target={setup} />
      ) : failure?.approvalDeclined && nativeFiles.length > 0 ? (
        <AgentFileChange
          value={{ status: "declined", files: nativeFiles }}
          locale={zh ? "zh" : "en"}
          paginate
          reveal={revealDiff}
        />
      ) : undefined}
      open={open}
      onOpenChange={onToggle}
    >
      {resultContent}
    </ToolExecution>
  );
}
