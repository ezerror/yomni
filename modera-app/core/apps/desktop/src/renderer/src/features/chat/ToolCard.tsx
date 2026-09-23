import { useEffect, useState } from "react";
import {
  ChevronRight,
  AlertCircle,
  Check,
  Clock3,
  LoaderCircle,
  Braces,
} from "lucide-react";
import type {
  ChatMessage,
  ToolCall,
  ToolDefinition,
  ToolPresentation,
} from "@modera/contracts";
import {
  parsedResult,
  toolMetric,
  toolResult,
  toolTarget,
} from "./toolPresentation";
import { ToolIcon } from "./ToolIcon";
import { ToolOutput } from "./ToolOutput";
export type ToolState = "running" | "done" | "failed" | "interrupted";
export function ToolCard({
  call,
  message,
  definition,
  icon,
  label,
  state,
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
  zh: boolean;
  open: boolean;
  onToggle: (value: boolean) => void;
  renderResult?: (fallback: React.ReactNode) => React.ReactNode;
}) {
  const presentation = definition?.presentation;
  const target = toolTarget(call, message, presentation);
  const output = parsedResult(message);
  const metric = toolMetric(output, presentation, zh);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (state !== "running") return;
    const start = Date.now();
    setElapsed(0);
    const timer = setInterval(
      () => setElapsed((Date.now() - start) / 1000),
      250,
    );
    return () => clearInterval(timer);
  }, [state]);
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
  const fallback =
    state === "failed" ? (
      <div className="tool-failure">
        <AlertCircle size={18} />
        <div>
          <strong>{status}</strong>
          <p>{toolResult(message).preview}</p>
        </div>
      </div>
    ) : message ? (
      <ToolOutput value={output} kind={presentation?.kind} zh={zh} />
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
        {state === "running" && (
          <span className="tool-elapsed">{elapsed.toFixed(1)} s</span>
        )}
      </div>
    );
  return (
    <details
      className={`tool-node ${state}`}
      data-tone={presentation?.tone ?? "slate"}
      data-kind={presentation?.kind ?? "generic"}
      open={open || undefined}
    >
      <summary
        title={call.name}
        onClick={(e) => {
          e.preventDefault();
          onToggle(!open);
        }}
      >
        <span className="tool-state" title={status} aria-label={status}>
          {state === "running" ? (
            <LoaderCircle size={12} className="tool-spinner" />
          ) : state === "done" ? (
            <span className="tool-success-dot" />
          ) : (
            <AlertCircle size={12} />
          )}
        </span>
        <span className="tool-badge">
          <ToolIcon name={presentation?.icon ?? icon} size={12} />
          {label}
        </span>
        {target && (
          <>
            <span className="tool-summary-divider">/</span>
            <span className="tool-target" title={target}>
              {target}
            </span>
          </>
        )}
        <span className={`tool-metric ${state}`}>
          {state === "running" ? (
            <>
              <span className="tool-pulse-bars">
                <i />
                <i />
                <i />
              </span>
              {elapsed.toFixed(1)} s
            </>
          ) : state === "done" ? (
            metric || (
              <>
                <Check size={10} />
                {zh ? "完成" : "Done"}
              </>
            )
          ) : (
            status
          )}
        </span>
        <ChevronRight size={12} className="tool-chevron" />
      </summary>
      {open && (
        <div className="tool-node-detail">
          <div className="tool-detail-heading">
            <span className="tool-detail-icon">
              <ToolIcon name={presentation?.icon ?? icon} size={18} />
            </span>
            <div>
              <strong>{label}</strong>
              <small>{target || call.name}</small>
            </div>
            <span className={`tool-detail-status ${state}`}>
              <Clock3 size={12} />
              {status}
            </span>
          </div>
          <div className="tool-rendered-output">
            {renderResult ? renderResult(fallback) : fallback}
          </div>
          {message?.images?.map((img, i) => (
            <img
              key={i}
              className="tool-image"
              alt={zh ? "工具截图" : "Tool screenshot"}
              src={`data:${img.mimeType};base64,${img.data}`}
            />
          ))}
          <details className="tool-raw">
            <summary>
              <Braces size={12} />
              {zh ? "调用详情" : "Call details"}
            </summary>
            <span>{zh ? "参数" : "Arguments"}</span>
            <pre>{JSON.stringify(call.input, null, 2)}</pre>
            {message && (
              <>
                <span>{zh ? "原始结果" : "Raw output"}</span>
                <pre>{message.content}</pre>
              </>
            )}
          </details>
        </div>
      )}
    </details>
  );
}
