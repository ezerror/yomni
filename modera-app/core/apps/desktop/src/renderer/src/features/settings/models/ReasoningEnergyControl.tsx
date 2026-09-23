import { useRef, type CSSProperties } from "react";
import { Power } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ReasoningEffort } from "@modera/contracts";
import { REASONING_EFFORTS } from "@modera/model-catalog";

interface Props {
  levels: readonly ReasoningEffort[];
  onChange(levels: readonly ReasoningEffort[]): void;
}
/** Pointer strokes paint independent capabilities; keyboard clicks remain toggles. */
export function ReasoningEnergyControl({ levels, onChange }: Props) {
  const { t } = useTranslation("core");
  const stroke = useRef<{ enabled: boolean; visited: Set<ReasoningEffort>; levels: readonly ReasoningEffort[] } | null>(null);
  function paint(level: ReasoningEffort) {
    const current = stroke.current;
    if (!current || current.visited.has(level)) return;
    current.visited.add(level);
    const next = REASONING_EFFORTS.filter(item => item === level ? current.enabled : current.levels.includes(item));
    if (!next.length) return;
    current.levels = next;
    onChange(next);
  }
  return <div className="model-effort-staircase" role="group" aria-label={t("models.reasoningLevels")}
    onPointerMove={event => {
      if (!stroke.current) return;
      const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-effort]");
      if (hit && event.currentTarget.contains(hit)) paint(hit.dataset.effort as ReasoningEffort);
    }}
    onPointerUp={() => { stroke.current = null; }}
    onPointerCancel={() => { stroke.current = null; }}
    onLostPointerCapture={() => { stroke.current = null; }}>
    {REASONING_EFFORTS.map((level, index) => <button key={level} type="button" data-effort={level} aria-pressed={levels.includes(level)}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        stroke.current = { enabled: !levels.includes(level), visited: new Set(), levels };
        paint(level);
      }}
      onClick={event => {
        if (event.detail !== 0) return;
        const next = REASONING_EFFORTS.filter(item => item === level ? !levels.includes(item) : levels.includes(item));
        if (next.length) onChange(next);
      }}>
      <span className="model-effort-energy" aria-hidden="true">
        {level === "none" ? <Power size={17} /> : <span className="model-effort-bar" style={{ "--energy-height": `${6 + (index - 1) * 4}px` } as CSSProperties} />}
      </span>
      <span>{t(`model.reasoning.${level}`)}</span>
    </button>)}
  </div>;
}
