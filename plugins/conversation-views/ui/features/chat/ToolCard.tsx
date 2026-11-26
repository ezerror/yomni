import { ToolExecution } from "@yomni/ui/tool-execution";
import { AgentFileChange, type AgentFileChangeData } from "@yomni/ui";
import { AlertCircle } from "@yomni/ui/icons";
import type {
  ChatMessage,
  ToolCall,
  ToolDefinition,
  ToolPresentation,
} from "@yomni/contracts";
import {
  parsedResult,
  toolMetric,
  toolResult,
  toolTarget,
} from "./toolPresentation";
import { ToolIcon } from "./ToolIcon";
import { ToolOutput } from "./ToolOutput";
import { displayCodexCommand } from "./commandDisplay";
export type ToolState = "running" | "done" | "failed" | "interrupted";

function codexFileChanges(input: unknown): AgentFileChangeData[] {
  const changes = (input as { changes?: unknown } | undefined)?.changes;
  if (!Array.isArray(changes)) return [];
  return changes.flatMap((change): AgentFileChangeData[] => {
    if (typeof change?.path !== "string" || typeof change.diff !== "string")
      return [];
    const path = change.path;
    switch (change.kind?.type) {
      case "add":
        return [{ path, before: "", after: change.diff }];
      case "delete":
        return [{ path, before: change.diff, after: "" }];
      case "update":
        return [{
          path,
          patch: change.diff,
          movePath: typeof change.kind.move_path === "string"
            ? change.kind.move_path
            : undefined,
        }];
      default:
        return [{ path }];
    }
  });
}

export function ToolCard({
  call,
  message,
  definition,
  icon,
  label,
  state,
  awaitingInput = false,
  zh,
  open,
  onToggle,
  renderResult,
}: {
  call: ToolCall;
  message?: ChatMessage;
  definition?: ToolDefinition;
  icon?: ToolPresentation["icon"];
  label: string;
  state: ToolState;
  awaitingInput?: boolean;
  zh: boolean;
  open: boolean;
  onToggle: (value: boolean) => void;
  renderResult?: (fallback: React.ReactNode) => React.ReactNode;
}) {
  const presentation = definition?.presentation;
  const nativeCommand = call.name === "cli.commandExecution";
  const nativeFiles = call.name === "cli.fileChange" ? codexFileChanges(call.input) : [];
  const commandInput = nativeCommand
    ? (call.input as
        | { command?: unknown; displayCommand?: unknown; cwd?: unknown }
        | undefined)
    : undefined;
  const command =
    typeof commandInput?.command === "string"
      ? displayCodexCommand(
          commandInput.command,
          typeof commandInput.displayCommand === "string"
            ? commandInput.displayCommand
            : undefined,
        )
      : undefined;
  const kind = nativeCommand ? "terminal" : presentation?.kind;
  const output = nativeCommand
    ? (message?.content ?? call.outputPreview)
    : parsedResult(message);
  const metric = toolMetric(output, presentation, zh);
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
  const target =
    command?.split(/\r?\n/, 1)[0] ??
    (nativeFiles.length === 1
      ? nativeFiles[0]?.path?.split(/[\\/]/).at(-1)
      : nativeFiles.length > 1
        ? zh ? `${nativeFiles.length} 个文件` : `${nativeFiles.length} files`
        : undefined) ??
    streamingPreview?.path ??
    toolTarget(call, message, presentation);
  const consoleOutput = nativeCommand
    ? {
        command,
        cwd:
          typeof commandInput?.cwd === "string" ? commandInput.cwd : undefined,
        output,
        status: state === "done" ? undefined : status,
      }
    : undefined;
  const fallback = consoleOutput ? (
    <ToolOutput name={call.name} value={consoleOutput} kind={kind} zh={zh} />
  ) : state === "failed" ? (
    <div className="tool-failure">
      <AlertCircle size={18} />
      <div>
        <strong>{status}</strong>
        <p>{toolResult(message).preview}</p>
      </div>
    </div>
  ) : nativeFiles.length > 0 ? (
    <AgentFileChange
      value={{ status: state === "done" ? "applied" : state, files: nativeFiles }}
      locale={zh ? "zh" : "en"}
    />
  ) : streamingPreview ? (
    <div className="tool-streaming-preview" role="status">
      <strong>{zh ? "正在准备工具调用" : "Preparing tool call"}</strong>
      {streamingPreview.path && <p>{streamingPreview.path}</p>}
      {streamingPreview.text && <pre>{streamingPreview.text}</pre>}
    </div>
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
  return (
    <ToolExecution
      name={call.name}
      kind={kind}
      title={label}
      target={target}
      metric={metric}
      state={state}
      awaitingInput={awaitingInput}
      tone={presentation?.tone ?? "slate"}
      icon={<ToolIcon name={presentation?.icon ?? icon} size={15} />}
      locale={zh ? "zh" : "en"}
      input={streamingPreview ? {} : call.input}
      output={state === "failed" && consoleOutput ? consoleOutput : output}
      open={open}
      onOpenChange={onToggle}
    >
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
    </ToolExecution>
  );
}
