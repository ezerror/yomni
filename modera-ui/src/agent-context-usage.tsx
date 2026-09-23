"use client";
import { useEffect, useRef, useState } from "react";
import { cx } from "./provider.js";

/** Metrics from the last prepared request; cached tokens are included in inputTokens. */
export interface AgentContextMetrics {
  inputTokens: number;
  inputBudget: number;
  outputTokens?: number;
  usage?: { inputTokens: number; outputTokens?: number; cacheReadTokens?: number };
}
export interface AgentContextUsageProps {
  context: AgentContextMetrics;
  compacting?: boolean;
  locale?: "zh" | "en";
  className?: string;
}
const formatTokens = (value: number) => value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value);
export function AgentContextUsage({ context, compacting = false, locale = "zh", className }: AgentContextUsageProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const zh = locale !== "en";
  const output = context.outputTokens ?? context.usage?.outputTokens ?? 0;
  const percent = context.inputBudget > 0 ? Math.round(((context.inputTokens + output) / context.inputBudget) * 100) : 0;
  const actualInput = context.usage?.inputTokens ?? 0;
  const cacheRead = context.usage?.cacheReadTokens ?? 0;
  const rows: [string, string][] = [
    [zh ? "上下文估算" : "Estimated context", `≈${formatTokens(context.inputTokens + output)}`],
    [zh ? "有效输入预算" : "Input budget", formatTokens(context.inputBudget)],
    [zh ? "本轮输出" : "Round output", `${context.usage ? "" : "≈"}${formatTokens(output)}`],
    ...(context.usage ? [
      [zh ? "本轮输入（含缓存）" : "Round input (including cache)", formatTokens(actualInput)],
      [zh ? "缓存命中" : "Cache read", formatTokens(cacheRead)],
      [zh ? "缓存命中率" : "Cache hit rate", `${(actualInput ? cacheRead / actualInput * 100 : 0).toFixed(1)}%`],
    ] as [string, string][] : []),
  ];
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  return <div ref={root} className={cx("mu-agent-context", compacting && "mu-agent-context-compacting", percent >= 85 && "mu-agent-context-near-limit", open && "mu-agent-context-open", className)} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button type="button" aria-label={zh ? "上下文占用" : "Context usage"} aria-expanded={open} onClick={() => setOpen(true)}>
      <svg viewBox="0 0 32 32" aria-hidden="true"><circle className="mu-agent-context-track" cx="16" cy="16" r="13" /><circle className="mu-agent-context-fill" cx="16" cy="16" r="13" pathLength="100" strokeDasharray={`${Math.min(100, Math.max(0, percent))} 100`} /></svg>
      <span>{compacting ? "…" : `${percent}%`}</span>
    </button>
    <div className="mu-agent-context-tooltip" role="tooltip"><strong>{compacting ? (zh ? "正在压缩上下文" : "Compacting context") : (zh ? "当前上下文" : "Current context")}</strong>{rows.map(([label, value]) => <div key={label}><span>{label}</span><span>{value}</span></div>)}<small>{zh ? "以最近一次发送为准；占用为估算，预算已预留输出空间。" : "Based on the last request; occupancy is estimated and output capacity is reserved."}</small></div>
  </div>;
}
