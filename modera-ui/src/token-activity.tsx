"use client";
import { useMemo, useState } from "react";
import { useUi } from "./provider.js";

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
    const weekly = weeks.map((week) => week.reduce((sum, cell) => sum + (cell.visible ? cell.day?.tokens ?? 0 : 0), 0));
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
    return { weeks, weekly, cumulative, max, months };
  }, [days, endDate, active]);
  function change(next: TokenActivityMode) { if (mode === undefined) setLocalMode(next); onModeChange?.(next); }
  const level = (value: number) => !value || !data.max ? 0 : value / data.max <= .18 ? 1 : value / data.max <= .42 ? 2 : value / data.max <= .72 ? 3 : 4;
  const heading = title === "Token 活动" && en ? "Token activity" : title;
  return <section className={["mu-token-activity", className].filter(Boolean).join(" ")} aria-label={heading}>
    <header className="mu-token-activity-header"><h3>{heading}</h3><div className="mu-token-activity-modes" role="group" aria-label={en ? "Statistics mode" : "统计方式"}>
      {([ ["daily", en ? "Daily" : "每日"], ["weekly", en ? "Weekly" : "每周"], ["cumulative", en ? "Cumulative" : "累计"] ] as const).map(([key, label]) => <button type="button" key={key} aria-pressed={active === key} onClick={() => change(key)}>{label}</button>)}
    </div></header>
    <div className="mu-token-activity-scroll"><div className="mu-token-activity-chart">
      <div className="mu-token-activity-months">{data.months.map((month, index) => <span key={index}>{month}</span>)}</div>
      <div className="mu-token-activity-grid" role="img" aria-label={en ? `Token activity over the past year, ${active} view` : `过去一年 Token 活动，${active === "daily" ? "每日" : active === "weekly" ? "每周" : "累计"}统计`}>
        {data.weeks.map((week, weekIndex) => <div className="mu-token-activity-week" key={weekIndex}>{week.map((cell, row) => {
          const value = active === "daily" ? cell.day?.tokens ?? 0 : active === "weekly" ? data.weekly[weekIndex] ?? 0 : data.cumulative[weekIndex] ?? 0;
          const height = value && data.max ? Math.max(1, Math.ceil(value / data.max * 7)) : 0;
          const visible = cell.visible && (active === "daily" || row >= 7 - height);
          const label = `${cell.date} · ${en ? active === "daily" ? "Daily" : active === "weekly" ? "Weekly" : "Cumulative" : active === "daily" ? "每日" : active === "weekly" ? "当周" : "累计"} ${compact(value)} Token${active === "daily" && cell.day?.runs ? ` · ${cell.day.runs} ${en ? "runs" : "次运行"}` : ""}`;
          return <span key={cell.date} className="mu-token-activity-cell" data-level={visible ? level(value) : "outside"} title={visible ? label : undefined} />;
        })}</div>)}
      </div>
      <div className="mu-token-activity-legend"><span>{en ? "Less" : "少"}</span>{[0, 1, 2, 3, 4].map((i) => <i key={i} data-level={i} />)}<span>{en ? "More" : "多"}</span></div>
    </div></div>
  </section>;
}
