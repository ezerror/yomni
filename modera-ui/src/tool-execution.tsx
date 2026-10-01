"use client";
import { useEffect, useId, useState, type ReactNode } from "react";
import { AlertCircle, Braces, Check, ChevronRight, Clock3, LoaderCircle, Wrench, Search, Globe2, FileText, FilePenLine, Terminal, ListTodo, MessageCircleQuestion } from "lucide-react";
import { cx } from "./provider.js";
import type { ExecutionStyle } from "./appearance.js";
import { useExecutionStyle } from "./execution-style.js";
import { AgentDisclosure } from "./agent-disclosure.js";

export type ToolExecutionState = "running" | "done" | "failed" | "interrupted";
/** Preserve plain-text errors and output instead of making a renderer fail to load. */
export function parseToolOutput(result?: string): unknown {
  if (result === undefined) return undefined;
  try { return JSON.parse(result); } catch { return result; }
}
/** Show invocation context immediately, before asynchronous renderer data arrives. */
export function toolInputTarget(input: unknown): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  for (const key of ["query", "path", "filePath", "command", "url", "question", "action"]) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 180);
  }
  return "";
}
export interface ToolExecutionProps {
  name: string;
  kind?: "web" | "browser" | "file" | "edit" | "search" | "terminal" | "tasks" | "question" | undefined;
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

export function ToolExecution({ name, kind, title, target, metric, tone = "slate", icon, state, input, output, error, children, open, defaultOpen, onOpenChange, locale = "zh", className, variant, awaitingInput = false }: ToolExecutionProps) {
  const displayTarget = target?.trim() || toolInputTarget(input);
  const Glyph = kind ? { web: Globe2, browser: Globe2, file: FileText, edit: FilePenLine, search: Search, terminal: Terminal, tasks: ListTodo, question: MessageCircleQuestion }[kind] : Wrench;
  const style = useExecutionStyle(variant);
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const [elapsed, setElapsed] = useState(0);
  const currentOpen = awaitingInput || (open ?? internalOpen ?? (state === "running"));
  const id = useId();
  const zh = locale !== "en";
  const status = state === "running" ? (zh ? "执行中" : "Running") : state === "done" ? (zh ? "已完成" : "Completed") : state === "failed" ? (zh ? "执行失败" : "Failed") : (zh ? "已中断" : "Interrupted");
  useEffect(() => {
    if (state !== "running") return;
    const started = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed((Date.now() - started) / 1000), 250);
    return () => window.clearInterval(timer);
  }, [state]);
  const toggle = () => { if (awaitingInput) return; if (open === undefined) setInternalOpen(!currentOpen); onOpenChange?.(!currentOpen); };
  return <section className={cx("mu-tool-execution", className)} data-state={state} data-tone={tone} data-variant={style} data-awaiting-input={awaitingInput || undefined}>
    <button type="button" className="mu-tool-execution-summary"  aria-expanded={currentOpen} aria-controls={id} onClick={toggle}>
      <span className="mu-tool-execution-indicator" aria-label={status}>{state === "running" ? <LoaderCircle size={12} className="mu-tool-execution-spin" /> : state === "done" ? <span className="mu-tool-execution-dot" /> : <AlertCircle size={12} />}</span>
      <span className="mu-tool-execution-badge">{icon ?? <Glyph size={13} />}{title}</span>
      {displayTarget && <><span className="mu-tool-execution-divider">/</span><strong className="mu-tool-execution-target" title={displayTarget}>{displayTarget}</strong></>}
      <span className="mu-tool-execution-metric" data-state={state}>{state === "running" ? <><span className="mu-tool-execution-pulse"><i /><i /><i /></span>{elapsed.toFixed(1)} s</> : state === "done" ? metric || <><Check size={11} />{zh ? "完成" : "Done"}</> : status}</span>
      <ChevronRight size={13} className={currentOpen ? "mu-tool-execution-chevron open" : "mu-tool-execution-chevron"} />
    </button>
    <AgentDisclosure open={currentOpen} id={id}><div className="mu-tool-execution-detail">
      <div className="mu-tool-execution-heading"><span className="mu-tool-execution-icon">{icon ?? <Glyph size={18} />}</span><span><strong>{title}</strong><small>{displayTarget || name}</small></span><span className="mu-tool-execution-status"><Clock3 size={12} />{status}</span></div>
      <div className="mu-tool-execution-body">{state === "running" ? children ?? <div className="mu-tool-execution-live" role="status"><LoaderCircle className="mu-tool-execution-spin" size={20} /><span>{zh ? "工具仍在工作，结果返回后会自动更新" : "Results will appear when the tool finishes"}</span><small>{elapsed.toFixed(1)} s</small></div> : state === "failed" ? <><div className="mu-tool-execution-error" role="alert"><AlertCircle size={17} />{error?.trim() || (typeof output === "object" && output && "error" in output ? String(output.error) : typeof output === "string" ? output : status)}</div>{children}</> : children ?? <ToolExecutionData value={output} />}</div>
      <details className="mu-tool-execution-raw"><summary><Braces size={13} />{zh ? "调用详情" : "Call details"}</summary><span>{zh ? "参数" : "Arguments"}</span><pre>{JSON.stringify(input, null, 2)}</pre>{output !== undefined && <><span>{zh ? "原始结果" : "Raw output"}</span><pre>{JSON.stringify(output, null, 2)}</pre></>}</details>
    </div></AgentDisclosure>
  </section>;
}

export function ToolExecutionData({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || value === undefined) return <span className="mu-tool-execution-empty">无内容</span>;
  if (typeof value === "boolean") return <span className={value ? "mu-tool-execution-yes" : "mu-tool-execution-empty"}>{value ? "是" : "否"}</span>;
  if (typeof value === "number") return <strong className="mu-tool-execution-number">{value.toLocaleString()}</strong>;
  if (typeof value === "string") return value.includes("\n") || value.length > 160 ? <pre className="mu-tool-execution-text">{value}</pre> : <span>{value || "—"}</span>;
  if (depth > 4) return <span className="mu-tool-execution-empty">请查看原始结果</span>;
  if (Array.isArray(value)) return <div className="mu-tool-execution-list">{value.slice(0, 20).map((item, index) => <div key={index}><ToolExecutionData value={item} depth={depth + 1} /></div>)}</div>;
  return <dl className="mu-tool-execution-fields">{Object.entries(value).slice(0, 35).map(([key, item]) => <div key={key}><dt>{key}</dt><dd><ToolExecutionData value={item} depth={depth + 1} /></dd></div>)}</dl>;
}
