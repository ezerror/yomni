"use client";
import { useRef, type CSSProperties } from "react";
import { Power } from "./icons.js";
import { cx, useUi } from "./provider.js";

export const reasoningEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "default"] as const;
export type ReasoningEffort = typeof reasoningEfforts[number];
export interface ReasoningEffortControlProps { levels: readonly ReasoningEffort[]; onChange: (levels: ReasoningEffort[]) => void; options?: readonly ReasoningEffort[] | undefined; readOnly?: boolean; labels?: Partial<Record<ReasoningEffort, string>>; className?: string; }

export function ReasoningEffortControl({ levels, onChange, options, readOnly = false, labels, className }: ReasoningEffortControlProps) {
  const { locale } = useUi();
  const stroke = useRef<{ enabled: boolean; visited: Set<ReasoningEffort>; levels: readonly ReasoningEffort[] } | null>(null);
  const choices = options ?? reasoningEfforts;
  const defaults = locale === "en" ? ["Off", "Minimal", "Low", "Medium", "High", "Ultra", "Maximum", "Model default"] : ["关闭", "最小", "低", "中", "高", "极高", "最大", "模型默认"];
  function paint(level: ReasoningEffort) {
    const current = stroke.current;
    if (readOnly || !current || current.visited.has(level)) return;
    current.visited.add(level);
    const next = choices.filter((item) => item === level ? current.enabled : current.levels.includes(item));
    if (!next.length) return;
    current.levels = next;
    onChange(next);
  }
  return <div className={cx("yomni-reasoning-effort", className)} role="group" aria-label={locale === "en" ? "Reasoning levels" : "可用思考等级"} onPointerMove={(event) => { if (!stroke.current) return; const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-effort]"); if (hit && event.currentTarget.contains(hit)) paint(hit.dataset.effort as ReasoningEffort); }} onPointerUp={() => { stroke.current = null; }} onPointerCancel={() => { stroke.current = null; }} onLostPointerCapture={() => { stroke.current = null; }}>
    {choices.map((level) => <button key={level} type="button" disabled={readOnly} data-effort={level} aria-pressed={levels.includes(level)} onPointerDown={(event) => { if (readOnly || event.button !== 0 || !event.isPrimary) return; event.currentTarget.focus({ preventScroll: true }); event.currentTarget.setPointerCapture(event.pointerId); stroke.current = { enabled: !levels.includes(level), visited: new Set(), levels }; paint(level); }} onClick={(event) => { if (readOnly || event.detail !== 0) return; const next = choices.filter((item) => item === level ? !levels.includes(item) : levels.includes(item)); if (next.length) onChange(next); }}><span className="yomni-reasoning-effort-energy">{level === "none" ? <Power size={17} /> : <span className="yomni-reasoning-effort-bar" style={{ "--energy-height": `${6 + (Math.min(reasoningEfforts.indexOf(level), 6) - 1) * 3}px` } as CSSProperties} />}</span><span>{labels?.[level] ?? defaults[reasoningEfforts.indexOf(level)]}</span></button>)}
  </div>;
}
