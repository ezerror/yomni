"use client";
import { useRef, type CSSProperties } from "react";
import { Power } from "lucide-react";
import { cx, useUi } from "./provider.js";

export const reasoningEfforts = ["none", "minimal", "low", "medium", "high", "ultra"] as const;
export type ReasoningEffort = typeof reasoningEfforts[number];
export interface ReasoningEffortControlProps { levels: readonly ReasoningEffort[]; onChange: (levels: ReasoningEffort[]) => void; labels?: Partial<Record<ReasoningEffort, string>>; className?: string; }

export function ReasoningEffortControl({ levels, onChange, labels, className }: ReasoningEffortControlProps) {
  const { locale } = useUi();
  const stroke = useRef<{ enabled: boolean; visited: Set<ReasoningEffort>; levels: readonly ReasoningEffort[] } | null>(null);
  const defaults = locale === "en" ? ["Off", "Minimal", "Low", "Medium", "High", "Ultra"] : ["关闭", "最小", "低", "中", "高", "极高"];
  function paint(level: ReasoningEffort) {
    const current = stroke.current;
    if (!current || current.visited.has(level)) return;
    current.visited.add(level);
    const next = reasoningEfforts.filter((item) => item === level ? current.enabled : current.levels.includes(item));
    if (!next.length) return;
    current.levels = next;
    onChange(next);
  }
  return <div className={cx("mu-reasoning-effort", className)} role="group" aria-label={locale === "en" ? "Reasoning levels" : "可用思考等级"} onPointerMove={(event) => { if (!stroke.current) return; const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-effort]"); if (hit && event.currentTarget.contains(hit)) paint(hit.dataset.effort as ReasoningEffort); }} onPointerUp={() => { stroke.current = null; }} onPointerCancel={() => { stroke.current = null; }} onLostPointerCapture={() => { stroke.current = null; }}>
    {reasoningEfforts.map((level, index) => <button key={level} type="button" data-effort={level} aria-pressed={levels.includes(level)} onPointerDown={(event) => { if (event.button !== 0 || !event.isPrimary) return; event.currentTarget.focus({ preventScroll: true }); event.currentTarget.setPointerCapture(event.pointerId); stroke.current = { enabled: !levels.includes(level), visited: new Set(), levels }; paint(level); }} onClick={(event) => { if (event.detail !== 0) return; const next = reasoningEfforts.filter((item) => item === level ? !levels.includes(item) : levels.includes(item)); if (next.length) onChange(next); }}><span className="mu-reasoning-effort-energy">{level === "none" ? <Power size={17} /> : <span className="mu-reasoning-effort-bar" style={{ "--energy-height": `${6 + (index - 1) * 4}px` } as CSSProperties} />}</span><span>{labels?.[level] ?? defaults[index]}</span></button>)}
  </div>;
}
