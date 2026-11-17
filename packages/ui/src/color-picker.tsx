"use client";
import { useId, useState, type CSSProperties, type PointerEvent } from "react";
import { Popover } from "radix-ui";
import { cx, useUi } from "./provider.js";
import { focusPopoverSurface } from "./popover-focus.js";

export const DEFAULT_ACCENT = "#3978F6";
export const DEFAULT_COLOR_PRESETS = ["#3978F6", "#6E49D8", "#0969C9", "#19834A", "#DF8C15", "#CF4E0A", "#D93962", "#DD0934", "#008783", "#4046C9", "#70B71A"] as const;

export function normalizeHexColor(value: string): string | null {
  const hex = value.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(hex)) return `#${[...hex].map((part) => part + part).join("").toUpperCase()}`;
  if (/^[0-9a-f]{6}$/i.test(hex)) return `#${hex.toUpperCase()}`;
  return null;
}

function toHsv(hex: string) {
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
  const max = Math.max(r!, g!, b!), min = Math.min(r!, g!, b!), delta = max - min;
  let h = 0;
  if (delta) {
    if (max === r) h = ((g! - b!) / delta) % 6;
    else if (max === g) h = (b! - r!) / delta + 2;
    else h = (r! - g!) / delta + 4;
  }
  return { h: (h * 60 + 360) % 360, s: max ? delta / max : 0, v: max };
}

function fromHsv(h: number, s: number, v: number) {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(Math.min(k, 4 - k, 1), 0)) * 255).toString(16).padStart(2, "0");
  };
  return `#${f(5)}${f(3)}${f(1)}`.toUpperCase();
}

export interface ColorPickerProps {
  label: string;
  value: string;
  onChange: (color: string) => void;
  disabled?: boolean;
  className?: string;
  presets?: readonly string[];
}

export function ColorPicker({ label, value, onChange, disabled, className, presets = DEFAULT_COLOR_PRESETS }: ColorPickerProps) {
  const { portal } = useUi();
  const id = useId();
  const color = normalizeHexColor(value) ?? DEFAULT_ACCENT;
  const hsv = toHsv(color);
  const [draft, setDraft] = useState(color);
  const [open, setOpen] = useState(false);
  const emit = (next: string) => { setDraft(next); onChange(next); };
  const updateSquare = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    emit(fromHsv(hsv.h, Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)), 1 - Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height))));
  };
  return <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (next) setDraft(color); }}>
    <Popover.Trigger type="button" disabled={disabled} className={cx("yomni-color-picker-trigger", className)} aria-label={label} aria-expanded={open} aria-controls={id}>
      <span className="yomni-color-picker-swatch" style={{ background: color }} aria-hidden="true" />
      <span>{color}</span>
    </Popover.Trigger>
    <Popover.Portal container={portal ?? undefined}><Popover.Content id={id} className="yomni-color-picker-content" align="end" sideOffset={8} collisionPadding={12} onOpenAutoFocus={focusPopoverSurface}>
      {presets.length > 0 && <div className="yomni-color-picker-presets" aria-label={`${label} presets`}>{presets.map((preset) => { const normalized = normalizeHexColor(preset); return normalized && <button key={normalized} type="button" aria-label={normalized} aria-pressed={normalized === color} style={{ background: normalized }} onClick={() => emit(normalized)} />; })}</div>}
      <div className="yomni-color-picker-square" style={{ "--yomni-picker-hue": `hsl(${hsv.h} 100% 50%)` } as CSSProperties} onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); updateSquare(event); }} onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) updateSquare(event); }} role="slider" aria-label={`${label} saturation and brightness`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(hsv.s * 100)} tabIndex={0} onKeyDown={(event) => { const step = event.shiftKey ? .1 : .01; if (event.key === "ArrowLeft") emit(fromHsv(hsv.h, Math.max(0, hsv.s - step), hsv.v)); else if (event.key === "ArrowRight") emit(fromHsv(hsv.h, Math.min(1, hsv.s + step), hsv.v)); else if (event.key === "ArrowUp") emit(fromHsv(hsv.h, hsv.s, Math.min(1, hsv.v + step))); else if (event.key === "ArrowDown") emit(fromHsv(hsv.h, hsv.s, Math.max(0, hsv.v - step))); else return; event.preventDefault(); }}>
        <span className="yomni-color-picker-handle" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />
      </div>
      <input className="yomni-color-picker-hue" type="range" min="0" max="359" value={Math.round(hsv.h)} aria-label={`${label} hue`} onChange={(event) => emit(fromHsv(Number(event.currentTarget.value), hsv.s, hsv.v))} />
      <div className="yomni-color-picker-hex"><span className="yomni-color-picker-swatch" style={{ background: color }} aria-hidden="true" /><label htmlFor={`${id}-hex`}>HEX</label><input id={`${id}-hex`} value={draft} maxLength={7} onChange={(event) => { const raw = event.currentTarget.value; setDraft(raw); const valid = normalizeHexColor(raw); if (valid) onChange(valid); }} onBlur={() => setDraft(color)} onKeyDown={(event) => { if (event.key === "Enter") setOpen(false); }} /></div>
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}
