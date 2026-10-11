"use client";
import { useEffect, useId, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Braces,
  ChevronRight,
  LoaderCircle,
  Wrench,
  Search,
  Globe2,
  FileText,
  FilePenLine,
  Terminal,
  ListTodo,
  MessageCircleQuestion,
} from "lucide-react";
import { cx } from "./provider.js";
import type { ExecutionStyle } from "./appearance.js";
import { useExecutionStyle } from "./execution-style.js";
import { AgentDisclosure } from "./agent-disclosure.js";
import { FileTypeIcon } from "./files.js";
import { lineDiff } from "./line-diff.js";

export type ToolExecutionState = "pending" | "running" | "done" | "failed" | "interrupted";
/** Preserve plain-text errors and output instead of making a renderer fail to load. */
export function parseToolOutput(result?: string): unknown {
  if (result === undefined) return undefined;
  try {
    return JSON.parse(result);
  } catch {
    return result;
  }
}
/** Show invocation context immediately, before asynchronous renderer data arrives. */
export function toolInputTarget(input: unknown): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  for (const key of [
    "query",
    "path",
    "filePath",
    "command",
    "url",
    "question",
    "action",
  ]) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim())
      return value.trim().slice(0, 180);
  }
  return "";
}
export interface ToolExecutionProps {
  name: string;
  kind?:
    | "web"
    | "browser"
    | "file"
    | "edit"
    | "search"
    | "terminal"
    | "tasks"
    | "question"
    | undefined;
  title: string;
  target?: string;
  metric?: string;
  tone?: "slate" | "blue" | "teal" | "violet" | "amber" | "rose";
  icon?: ReactNode;
  state: ToolExecutionState;
  input?: unknown;
  output?: unknown;
  error?: string | undefined;
  children?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  locale?: "zh" | "en";
  className?: string;
  variant?: ExecutionStyle;
  awaitingInput?: boolean;
}

export function ToolExecution({
  name,
  kind,
  title,
  target,
  metric,
  tone = "slate",
  icon,
  state,
  input,
  output,
  error,
  children,
  open,
  defaultOpen,
  onOpenChange,
  locale = "zh",
  className,
  variant,
  awaitingInput = false,
}: ToolExecutionProps) {
  const displayTarget = target?.trim() || toolInputTarget(input);
  const Glyph = kind
    ? {
        web: Globe2,
        browser: Globe2,
        file: FileText,
        edit: FilePenLine,
        search: Search,
        terminal: Terminal,
        tasks: ListTodo,
        question: MessageCircleQuestion,
      }[kind]
    : Wrench;
  const style = useExecutionStyle(variant);
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const [elapsed, setElapsed] = useState(0);
  const currentOpen =
    awaitingInput || (open ?? internalOpen ?? state === "running");
  const id = useId();
  const zh = locale !== "en";
  const file = kind === "file" || kind === "edit";
  const result =
    output && typeof output === "object" && !Array.isArray(output)
      ? (output as Record<string, unknown>)
      : undefined;
  const directory =
    result?.type === "directory" || Array.isArray(result?.entries);
  const fileName = file
    ? displayTarget
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .at(-1) || displayTarget
    : displayTarget;
  const displayTitle =
    file && /^(读取文件或目录|Read file or directory)$/.test(title)
      ? directory
        ? zh
          ? "读取目录"
          : "Read directory"
        : zh
          ? "读取文件"
          : "Read file"
      : title;
  const contentLines =
    typeof result?.content === "string" && result.content
      ? result.content.split(/\r?\n/)
      : [];
  const firstLine = contentLines[0]?.match(/^\s*(\d+):/);
  const lineMetric =
    file && firstLine
      ? `L${firstLine[1]}–${Number(firstLine[1]) + contentLines.length - 1}`
      : undefined;
  const displayMetric = directory
    ? `${Array.isArray(result?.entries) ? result.entries.length : 0} ${zh ? "项" : "items"}`
    : (lineMetric ?? metric);
  const editFiles = kind === "edit" && result ? (Array.isArray(result.files) ? result.files : Array.isArray(result.changes) ? result.changes : [result]) : [];
  const editStats = editFiles.reduce<{ added: number; removed: number } | undefined>((stats, item) => {
    if (!item || typeof item !== "object" || !("before" in item) || !("after" in item) || typeof item.before !== "string" || typeof item.after !== "string") return stats;
    const diff = lineDiff(item.before, item.after);
    return { added: (stats?.added ?? 0) + diff.added, removed: (stats?.removed ?? 0) + diff.removed };
  }, undefined);
  const status =
    state === "pending"
      ? zh ? "等待执行" : "Pending"
      : state === "running"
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
  useEffect(() => {
    if (state !== "running") return;
    const started = Date.now();
    setElapsed(0);
    const timer = window.setInterval(
      () => setElapsed((Date.now() - started) / 1000),
      250,
    );
    return () => window.clearInterval(timer);
  }, [state]);
  const toggle = () => {
    if (awaitingInput) return;
    if (open === undefined) setInternalOpen(!currentOpen);
    onOpenChange?.(!currentOpen);
  };
  return (
    <section
      className={cx("mu-tool-execution", className)}
      data-kind={kind}
      data-state={state}
      data-tone={tone}
      data-variant={style}
      data-awaiting-input={awaitingInput || undefined}
      data-open={currentOpen}
    >
      <span className="mu-tool-execution-indicator" role="img" aria-label={status}>
        <span className="mu-tool-execution-dot" />
      </span>
      <button
        type="button"
        className="mu-tool-execution-summary"
        aria-expanded={currentOpen}
        aria-controls={id}
        onClick={toggle}
      >
        <span className="mu-tool-execution-badge">
          {icon ?? <Glyph size={13} />}
          {displayTitle}
        </span>
        {state === "running" && <LoaderCircle size={13} className="mu-tool-execution-spin mu-tool-execution-running" aria-hidden="true" />}
        {displayTarget && (
          <>
            <span className="mu-tool-execution-divider">/</span>
            <strong className="mu-tool-execution-target" title={displayTarget}>
              {file && (
                <FileTypeIcon
                  path={displayTarget}
                  kind={directory ? "directory" : "file"}
                />
              )}
              <span>{fileName}</span>
            </strong>
          </>
        )}
        {(state === "running" || (state === "done" && (editStats || displayMetric))) && <span className={`mu-tool-execution-metric${editStats ? " mu-tool-execution-diff-metric" : ""}`} data-state={state}>
          {state === "running" ? (
            <>
              <span className="mu-tool-execution-pulse">
                <i />
                <i />
                <i />
              </span>
              {elapsed.toFixed(1)} s
            </>
          ) : state === "done" ? (
            editStats ? <><span className="added">+{editStats.added}</span>{editStats.removed > 0 && <span className="removed">−{editStats.removed}</span>}</> : displayMetric
          ) : (
            status
          )}
        </span>}
        <ChevronRight
          size={13}
          className={
            currentOpen
              ? "mu-tool-execution-chevron open"
              : "mu-tool-execution-chevron"
          }
        />
      </button>
      <AgentDisclosure open={currentOpen} id={id}>
        <div className="mu-tool-execution-detail">
          <div className="mu-tool-execution-body">
            {state === "pending" ? <div className="mu-tool-execution-empty" role="status">{status}</div> : state === "running" ? (
              (children ?? (
                <div className="mu-tool-execution-live" role="status">
                  <LoaderCircle className="mu-tool-execution-spin" size={20} />
                  <span>
                    {zh
                      ? "工具仍在工作，结果返回后会自动更新"
                      : "Results will appear when the tool finishes"}
                  </span>
                  <small>{elapsed.toFixed(1)} s</small>
                </div>
              ))
            ) : state === "failed" ? (
              <>
                <div className="mu-tool-execution-error" role="alert">
                  <AlertCircle size={17} />
                  {error?.trim() ||
                    (typeof output === "object" && output && "error" in output
                      ? String(output.error)
                      : typeof output === "string"
                        ? output
                        : status)}
                </div>
              </>
            ) : (
              (children ?? <ToolExecutionData value={output} />)
            )}
          </div>
          <details className="mu-tool-execution-raw">
            <summary>
              <Braces size={13} />
              {zh ? "调用详情" : "Call details"}
            </summary>
            <span>{zh ? "参数" : "Arguments"}</span>
            <pre>{JSON.stringify(input, null, 2)}</pre>
            {output !== undefined && (
              <>
                <span>{zh ? "原始结果" : "Raw output"}</span>
                <pre>{JSON.stringify(output, null, 2)}</pre>
              </>
            )}
          </details>
        </div>
      </AgentDisclosure>
    </section>
  );
}

export function ToolExecutionData({
  value,
  depth = 0,
}: {
  value: unknown;
  depth?: number;
}) {
  if (value === null || value === undefined)
    return <span className="mu-tool-execution-empty">无内容</span>;
  if (typeof value === "boolean")
    return (
      <span
        className={value ? "mu-tool-execution-yes" : "mu-tool-execution-empty"}
      >
        {value ? "是" : "否"}
      </span>
    );
  if (typeof value === "number")
    return (
      <strong className="mu-tool-execution-number">
        {value.toLocaleString()}
      </strong>
    );
  if (typeof value === "string")
    return value.includes("\n") || value.length > 160 ? (
      <pre className="mu-tool-execution-text">{value}</pre>
    ) : (
      <span>{value || "—"}</span>
    );
  if (depth > 4)
    return <span className="mu-tool-execution-empty">请查看原始结果</span>;
  if (Array.isArray(value))
    return (
      <div className="mu-tool-execution-list">
        {value.slice(0, 20).map((item, index) => (
          <div key={index}>
            <ToolExecutionData value={item} depth={depth + 1} />
          </div>
        ))}
      </div>
    );
  return (
    <dl className="mu-tool-execution-fields">
      {Object.entries(value)
        .slice(0, 35)
        .map(([key, item]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>
              <ToolExecutionData value={item} depth={depth + 1} />
            </dd>
          </div>
        ))}
    </dl>
  );
}
