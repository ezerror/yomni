import { Tooltip } from "./tooltip.js";
"use client";
import { useId, useState, type ReactNode } from "react";
import { cx } from "./provider.js";

export interface UsagePoint { date: string; input: number; output: number; }
export interface UsageModel { name: string; tokens: number; requests?: number; }
const compact = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1_000 ? `${(value / 1_000).toFixed(1)}K` : String(value);

export function UsageStat({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return <div className="mu-usage-stat"><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</div>;
}
export function UsageTrendChart({ data, labels = { input: "Input", output: "Output" }, emptyLabel = "No usage data" }: { data: readonly UsagePoint[]; labels?: { input: string; output: string }; emptyLabel?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <div className="mu-usage-chart-empty">{emptyLabel}</div>;
  const w = 560, h = 170, left = 44, right = 12, top = 12, bottom = 27;
  const plotW = w - left - right, plotH = h - top - bottom;
  const max = Math.max(1, ...data.flatMap((point) => [point.input, point.output]));
  const x = (i: number) => left + (data.length === 1 ? plotW / 2 : i / (data.length - 1) * plotW);
  const y = (v: number) => top + (1 - v / max) * plotH;
  const path = (key: "input" | "output") => data.map((point, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(point[key]).toFixed(1)}`).join("");
  const active = hover === null ? null : data[hover];
  return <div className="mu-usage-trend"><div className="mu-usage-legend"><span><i data-series="input" />{labels.input}</span><span><i data-series="output" />{labels.output}</span></div><div className="mu-usage-trend-plot"><svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${labels.input} / ${labels.output}`} onMouseLeave={() => setHover(null)} onMouseMove={(event) => { const rect = event.currentTarget.getBoundingClientRect(); const pointX = (event.clientX - rect.left) / rect.width * w; setHover(Math.max(0, Math.min(data.length - 1, Math.round((pointX - left) / plotW * (data.length - 1))))); }}>
    {[0, .5, 1].map((fraction) => <g key={fraction}><line x1={left} x2={w-right} y1={y(max*fraction)} y2={y(max*fraction)} className="mu-usage-gridline" /><text x={left-7} y={y(max*fraction)+4} textAnchor="end" className="mu-usage-axis">{compact(max*fraction)}</text></g>)}
    <path d={path("input")} fill="none" className="mu-usage-line-input" /><path d={path("output")} fill="none" className="mu-usage-line-output" />
    {hover !== null && <g><line x1={x(hover)} x2={x(hover)} y1={top} y2={top+plotH} className="mu-usage-hover-line" /><circle cx={x(hover)} cy={y(data[hover]!.input)} r="4" className="mu-usage-point-input" /><circle cx={x(hover)} cy={y(data[hover]!.output)} r="4" className="mu-usage-point-output" /></g>}
    {[0, Math.floor((data.length-1)/2), data.length-1].map((i, index) => <text key={index} x={x(i)} y={h-5} textAnchor={index === 0 ? "start" : index === 2 ? "end" : "middle"} className="mu-usage-axis">{data[i]!.date.slice(5)}</text>)}
  </svg>{active && <div className="mu-usage-tooltip" style={{ left: `${Math.min(78, Math.max(10, hover! / Math.max(1, data.length-1)*85))}%` }}><strong>{active.date}</strong><span>{labels.input}: {compact(active.input)}</span><span>{labels.output}: {compact(active.output)}</span></div>}</div></div>;
}
export function TokenUsageTrend({ data, labels = { input: "Input", output: "Output" }, emptyLabel = "No usage data" }: { data: readonly UsagePoint[]; labels?: { input: string; output: string }; emptyLabel?: string }) {
  const [active, setActive] = useState<number | null>(null);
  const gradientId = useId().replace(/:/g, "");
  const points = data.slice(-60);
  if (!points.length) return <div className="mu-usage-chart-empty">{emptyLabel}</div>;
  const total = (point: UsagePoint) => point.input + point.output;
  const max = Math.max(1, ...points.map(total));
  const x = (index: number) => index / Math.max(1, points.length - 1) * 100;
  const y = (point: UsagePoint) => 44 - total(point) / max * 38;
  const line = points.map((point, index) => `${index ? "L" : "M"}${x(index)},${y(point)}`).join(" ");
  const selected = active === null ? null : points[active];
  return <div className="mu-token-usage-trend"><svg viewBox="0 0 100 48" preserveAspectRatio="none" role="img" aria-label="Token usage trend" onPointerLeave={() => setActive(null)}><defs><linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--mu-accent)" stopOpacity=".28" /><stop offset="1" stopColor="var(--mu-accent)" stopOpacity="0" /></linearGradient></defs><path d={`${line} L100,48 L0,48 Z`} fill={`url(#${gradientId})`} /><path d={line} fill="none" stroke="var(--mu-accent)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />{points.map((point, index) => <circle key={point.date} cx={x(index)} cy={y(point)} r={active === index ? 1.8 : 1.2} className="mu-token-usage-trend-point" onPointerEnter={() => setActive(index)} />)}</svg><div className="mu-token-usage-trend-axis"><span>{points[0]!.date}</span><b>{compact(max)} max</b><span>{points.at(-1)!.date}</span></div>{selected && <div className="mu-token-usage-trend-tooltip" style={{ left: `${Math.min(82, Math.max(4, x(active!)))}%` }}><strong>{selected.date}</strong><span>{compact(total(selected))} Token</span><small>{labels.input} {compact(selected.input)} · {labels.output} {compact(selected.output)}</small></div>}</div>;
}
export function UsageDonutChart({ data, centerLabel = "Total tokens", emptyLabel = "No model usage" }: { data: readonly UsageModel[]; centerLabel?: string; emptyLabel?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const items = [...data].filter((item) => item.tokens > 0).sort((a,b) => b.tokens-a.tokens);
  const total = items.reduce((sum, item) => sum + item.tokens, 0);
  if (!total) return <div className="mu-usage-chart-empty">{emptyLabel}</div>;
  const colors = ["var(--mu-accent)", "#35a782", "#db9451", "#a775dc", "#58abc4", "#dc6e87"];
  let consumed = 0;
  return <div className="mu-usage-donut"><div className="mu-usage-donut-plot"><svg viewBox="0 0 140 140" role="img" aria-label={centerLabel}><circle cx="70" cy="70" r="48" fill="none" stroke="var(--mu-soft)" strokeWidth="17" />{items.map((item,i) => { const fraction = item.tokens / total; const offset = consumed; consumed += fraction; return <circle key={item.name} cx="70" cy="70" r="48" fill="none" stroke={colors[i % colors.length]} strokeWidth="17" strokeDasharray={`${fraction*301.6} ${301.6-fraction*301.6}`} strokeDashoffset={-offset*301.6} transform="rotate(-90 70 70)" className={cx("mu-usage-donut-segment", hover !== null && hover !== i && "mu-usage-donut-dim")} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />; })}<text x="70" y="67" textAnchor="middle" className="mu-usage-donut-value">{compact(total)}</text><text x="70" y="83" textAnchor="middle" className="mu-usage-donut-label">{centerLabel}</text></svg></div><div className="mu-usage-donut-legend">{items.map((item,i) => <div key={item.name} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}><i style={{ background: colors[i % colors.length] }} /><span>{item.name}</span><strong>{(item.tokens/total*100).toFixed(1)}%</strong></div>)}</div></div>;
}
export function UsageRankList({ data }: { data: readonly { name: string; detail: string; value: string | number; icon?: ReactNode }[] }) {
  return <div className="mu-usage-rank-list">{data.map((item) => <div key={item.name}><i>{item.icon ?? item.name.slice(0, 1)}</i><span><b>{item.name}</b><small>{item.detail}</small></span><strong>{item.value}</strong></div>)}</div>;
}
export function UsageShareBars({ data }: { data: readonly { name: string; value: number }[] }) {
  const total = data.reduce((sum, item) => sum + item.value, 0);
  return <div className="mu-usage-share-bars">{data.map((item) => <Tooltip key={item.name} content={`${item.name} · ${compact(item.value)}`}><div  ><span>{item.name}</span><div><i style={{ width: `${total ? item.value / total * 100 : 0}%` }} /></div><b>{compact(item.value)}</b></div></Tooltip>)}</div>;
}
export function UsageEffortBars({ data }: { data: readonly { name: string; runs: number }[] }) {
  const total = data.reduce((sum, item) => sum + item.runs, 0);
  const colors = ["var(--mu-accent)", "#6b9df2", "#52b4a0", "#c394eb", "#e6a35e"];
  return <div className="mu-usage-effort-bars">{data.map((item, index) => { const share = total ? item.runs / total * 100 : 0; return <Tooltip key={item.name} content={`${item.name} · ${item.runs} · ${Math.round(share)}%`}><div   style={{ height: `${Math.max(28, share)}%`, background: `color-mix(in srgb, ${colors[index % colors.length]} 72%, transparent)` }}><span>{item.name}</span><b>{Math.round(share)}%</b></div></Tooltip>; })}</div>;
}
