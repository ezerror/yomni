"use client";
import { useMemo, useState } from "react";
import { useUi } from "./provider.js";
import { Tabs, TabsList, TabsTrigger } from "./tabs.js";

export interface TokenActivityDay { date: string; tokens: number; inputTokens?: number; outputTokens?: number; runs?: number; }
export type TokenActivityMode = "daily" | "weekly" | "cumulative";
export interface TokenActivityProps {
  days: readonly TokenActivityDay[];
  endDate?: string;
  title?: string;
  mode?: TokenActivityMode;
  defaultMode?: TokenActivityMode;
  onModeChange?: (mode: TokenActivityMode) => void;
  className?: string;
}
const dayMs = 86400000;
function utcDay(value: string) { const time = Date.parse(`${value}T00:00:00Z`); return Number.isFinite(time) ? time : NaN; }
function dayKey(time: number) { return new Date(time).toISOString().slice(0, 10); }
function compact(value: number) { return new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 1 }).format(value); }
/** A 53-week agent token heatmap, extracted from the usage plugin's Token 活动 card. */
export function TokenActivity({ days, endDate, title = "Token 活动", mode, defaultMode = "daily", onModeChange, className }: TokenActivityProps) {
  const { locale } = useUi();
  const en = locale === "en";
  const [localMode, setLocalMode] = useState<TokenActivityMode>(defaultMode);
  const [hoveredColumn, setHoveredColumn] = useState<number | null>(null);
  const [tip, setTip] = useState<{ date: string; start: string; tokens: number; input: number; output: number; runs: number; x: number; y: number } | null>(null);
  const active = mode ?? localMode;
  const data = useMemo(() => {
    const end = utcDay(endDate ?? new Date().toISOString().slice(0, 10));
    const safeEnd = Number.isFinite(end) ? end : Date.now();
    const start = safeEnd - 364 * dayMs;
    const gridStart = start - new Date(start).getUTCDay() * dayMs;
    const byDate = new Map(days.map((day) => [day.date, day]));
    const weeks = Array.from({ length: 53 }, (_, week) => Array.from({ length: 7 }, (_, weekday) => {
      const time = gridStart + (week * 7 + weekday) * dayMs;
      const date = dayKey(time);
      return { date, time, day: byDate.get(date), visible: time >= start && time <= safeEnd };
    }));
    const totals = weeks.map((week) => week.reduce((sum, cell) => ({ tokens: sum.tokens + (cell.visible ? cell.day?.tokens ?? 0 : 0), input: sum.input + (cell.visible ? cell.day?.inputTokens ?? 0 : 0), output: sum.output + (cell.visible ? cell.day?.outputTokens ?? 0 : 0), runs: sum.runs + (cell.visible ? cell.day?.runs ?? 0 : 0) }), { tokens: 0, input: 0, output: 0, runs: 0 }));
    const weekly = totals.map((item) => item.tokens);
    let running = 0;
    const cumulative = weekly.map((total) => (running += total));
    const values = active === "daily" ? weeks.flat().filter((cell) => cell.visible).map((cell) => cell.day?.tokens ?? 0) : active === "weekly" ? weekly : cumulative;
    const max = Math.max(0, ...values);
    let lastMonth = -1;
    let lastLabel = -10;
    const months = weeks.map((week, index) => {
      const first = week.find((cell) => cell.visible);
      if (!first) return null;
      const month = new Date(first.time).getUTCMonth();
      const changed = month !== lastMonth;
      lastMonth = month;
      if (changed && index - lastLabel >= 5) { lastLabel = index; return `${month + 1}月`; }
      return null;
    });
    return { weeks, weekly, cumulative, totals, max, months };
  }, [days, endDate, active]);
  function change(next: TokenActivityMode) { if (mode === undefined) setLocalMode(next); onModeChange?.(next); }
  const level = (value: number) => !value || !data.max ? 0 : value / data.max <= .18 ? 1 : value / data.max <= .42 ? 2 : value / data.max <= .72 ? 3 : 4;
  const heading = title === "Token 活动" && en ? "Token activity" : title;
  return <section className={["yomni-token-activity", className].filter(Boolean).join(" ")} aria-label={heading}>
    <header className="yomni-token-activity-header"><h3>{heading}</h3><Tabs variant="quiet" value={active} onValueChange={(value) => change(value as TokenActivityMode)}><TabsList aria-label={en ? "Statistics mode" : "统计方式"}>{([ ["daily", en ? "Daily" : "每日"], ["weekly", en ? "Weekly" : "每周"], ["cumulative", en ? "Cumulative" : "累计"] ] as const).map(([key, label]) => <TabsTrigger key={key} value={key}>{label}</TabsTrigger>)}</TabsList></Tabs></header>
    <div className="yomni-token-activity-scroll"><div className="yomni-token-activity-chart">
      <div className="yomni-token-activity-months">{data.months.map((month, index) => <span key={index}>{month}</span>)}</div>
      <div key={active} className="yomni-token-activity-grid" role="img" aria-label={en ? `Token activity over the past year, ${active} view` : `过去一年 Token 活动，${active === "daily" ? "每日" : active === "weekly" ? "每周" : "累计"}统计`}>
        {data.weeks.map((week, weekIndex) => <div className="yomni-token-activity-week" key={weekIndex}>{week.map((cell, row) => {
          const value = active === "daily" ? cell.day?.tokens ?? 0 : active === "weekly" ? data.weekly[weekIndex] ?? 0 : data.cumulative[weekIndex] ?? 0;
          const height = value && data.max ? Math.max(1, Math.ceil(value / data.max * 7)) : 0;
          const visible = cell.visible && (active === "daily" || row >= 7 - height);
          const totals = active === "daily" ? { input: cell.day?.inputTokens ?? 0, output: cell.day?.outputTokens ?? 0, runs: cell.day?.runs ?? 0 } : data.totals[weekIndex]!;
          const delay = active === "daily" ? (weekIndex + row) * 9 : weekIndex * 8 + (6 - row) * 24;
          return <span key={cell.date} className={`yomni-token-activity-cell${active !== "daily" ? " yomni-token-activity-histogram" : ""}${hoveredColumn === weekIndex && active !== "daily" ? " yomni-token-activity-column-hover" : ""}`} style={{ animationDelay: `${delay}ms` }} data-level={cell.visible ? visible ? level(value) : 0 : "outside"} onPointerEnter={(event) => { if (!cell.visible) return; setHoveredColumn(weekIndex); setTip({ date: cell.date, start: week[0]?.date ?? cell.date, tokens: value, input: totals.input, output: totals.output, runs: totals.runs, x: event.clientX, y: event.clientY }); }} onPointerMove={(event) => setTip((current) => current ? { ...current, x: event.clientX, y: event.clientY } : null)} onPointerLeave={() => { setHoveredColumn(null); setTip(null); }} />;
        })}</div>)}
      </div>
      <div className="yomni-token-activity-legend"><span>{en ? "Less" : "少"}</span>{[0, 1, 2, 3, 4].map((i) => <i key={i} data-level={i} />)}<span>{en ? "More" : "多"}</span></div>
    </div></div>
    {tip && <div className="yomni-token-activity-tooltip" style={{ left: Math.min(tip.x + 14, window.innerWidth - 205), top: Math.min(tip.y + 12, window.innerHeight - 110) }}><strong>{active === "daily" ? tip.date : `${tip.start} — ${tip.date}`}</strong><span>{compact(tip.tokens)} Token</span><small>{en ? "Input" : "输入"} {compact(tip.input)} · {en ? "Output" : "输出"} {compact(tip.output)}</small><small>{tip.runs} {en ? "runs" : "次运行"}</small></div>}
  </section>;
}
