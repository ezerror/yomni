"use client";
import { useState, type CSSProperties } from "react";

const tier: Record<string, string> = {
  none: "#7b858e",
  minimal: "#2f9c94",
  low: "#20ad9c",
  medium: "#398bc6",
  high: "#6366d6",
  xhigh: "#9160c7",
  max: "#ad53b5",
};
export function ModelEffortSlider({
  options,
  value,
  label,
  valueLabel,
  disabled,
  onChange,
}: {
  options: readonly { value: string; label: string }[];
  value: string | undefined;
  label: string;
  valueLabel?: string | undefined;
  disabled?: boolean | undefined;
  onChange?: ((value: string) => void) | undefined;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const [moving, setMoving] = useState(false);
  const selected = options.findIndex((option) => option.value === value);
  const last = options.length - 1;
  const position = drag ?? Math.max(0, selected);
  const color = (index: number) =>
    tier[options[index]?.value ?? ""] ?? "var(--yomni-accent)";
  const low = Math.floor(position),
    high = Math.ceil(position);
  const ink =
    low === high
      ? color(low)
      : `color-mix(in srgb, ${color(low)} ${(1 - position + low) * 100}%, ${color(high)})`;
  const commit = (index: number) => {
    const next = options[Math.max(0, Math.min(last, index))];
    if (next && next.value !== value) onChange?.(next.value);
  };
  const locate = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return Math.max(
      0,
      Math.min(
        last,
        ((event.clientX - rect.left - 12) / Math.max(1, rect.width - 24)) * last,
      ),
    );
  };
  return (
    <div
      className="yomni-effort-slider"
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={Math.round(position)}
      aria-valuetext={
        drag === null && selected < 0
          ? (valueLabel ?? label)
          : options[Math.round(position)]?.label
      }
      aria-disabled={disabled}
      data-dragging={moving || undefined}
      data-following={(selected < 0 && drag === null) || undefined}
      style={
        {
          "--effort-position": `${(position / last) * 100}%`,
          "--effort-color": ink,
        } as CSSProperties
      }
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        setMoving(false);
        setDrag(locate(event));
      }}
      onPointerMove={(event) => {
        if (drag !== null && !disabled) {
          const next = locate(event);
          if (Math.abs(next - drag) > 0.03) setMoving(true);
          setDrag(next);
        }
      }}
      onPointerUp={(event) => {
        if (drag === null) return;
        if (!disabled) commit(Math.round(locate(event)));
        setDrag(null);
        setMoving(false);
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => {
        setDrag(null);
        setMoving(false);
      }}
      onLostPointerCapture={() => {
        setDrag(null);
        setMoving(false);
      }}
      onBlur={() => {
        setDrag(null);
        setMoving(false);
      }}
      onKeyDown={(event) => {
        if (disabled) return;
        const delta = {
          ArrowRight: 1,
          ArrowUp: 1,
          ArrowLeft: -1,
          ArrowDown: -1,
        }[event.key];
        if (delta === undefined && event.key !== "Home" && event.key !== "End")
          return;
        event.preventDefault();
        event.stopPropagation();
        commit(
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : Math.max(0, selected) + delta!,
        );
      }}
    >
      <div className="yomni-effort-rail">
        <span className="yomni-effort-fill" />
        <span className="yomni-effort-stops" aria-hidden>
          {options.map((option) => (
            <i key={option.value} />
          ))}
        </span>
        <span className="yomni-effort-thumb" />
      </div>
    </div>
  );
}
