"use client";
import { useId, useState, type ReactNode } from "react";
import { ChevronRight } from "./icons.js";
import { SettingsPreview } from "./settings-atlas.js";

interface Metric {
  label: string;
  format: (n: number, index?: number) => string;
  values: readonly number[];
}
interface TrendProps {
  dates: readonly string[];
  metrics: readonly Metric[];
  onInspect: (index: number) => void;
}
/** All series share the same ordered time axis. Missing observations are zero. */
export function SettingsTrend({ dates, metrics, onInspect }: TrendProps) {
  const uid = useId().replace(/:/g, ""),
    [metric, M] = useState(0),
    [day, H] = useState<number | null>(null);
  const current = metrics[metric] ?? metrics[0],
    count = dates.length;
  if (!current || !count) return null;
  const max = (Math.max(0, ...current.values) || 1) * 1.1,
    selected = Math.min(day ?? count - 1, count - 1),
    pct = (selected / Math.max(count - 1, 1)) * 100;
  const points = dates.map((_, i) => ({
    x: (i / Math.max(1, count - 1)) * 640,
    y: 160 - ((current.values[i] ?? 0) / max) * 154,
  }));
  const path = points
    .map(({ x, y }, i) => {
      const last = points[i - 1];
      if (!last) return "M0 " + y;
      const mid = (last.x + x) / 2;
      return "C" + mid + " " + last.y + " " + mid + " " + y + " " + x + " " + y;
    })
    .join(" ");
  const detail = current.format(current.values[selected] ?? 0, selected);
  return (
    <SettingsPreview className="atlas-stats">
      <div className="atlas-numbers">
        {metrics.map(({ label, format, values }, i) => (
          <button
            type="button"
            key={label}
            onClick={() => M(i)}
            aria-pressed={current === metrics[i]}
          >
            <small>{label}</small>
            <strong>{format(values.reduce((x, y) => x + y, 0))}</strong>
          </button>
        ))}
      </div>
      <div
        className="atlas-chart"
        key={count + "-" + metric}
        tabIndex={0}
        role="slider"
        aria-label={current.label}
        aria-valuenow={selected + 1}
        aria-valuemin={1}
        aria-valuemax={count}
        aria-valuetext={dates[selected] + " " + detail}
        onBlur={() => H(null)}
        onPointerLeave={() => H(null)}
        onPointerMove={(e) => {
          let rect = e.currentTarget.getBoundingClientRect();
          H(
            Math.max(
              0,
              Math.min(
                count - 1,
                Math.round(((e.clientX - rect.x) / rect.width) * (count - 1)),
              ),
            ),
          );
        }}
        onKeyDown={(e) => {
          if (
            [
              "ArrowLeft",
              "ArrowDown",
              "ArrowRight",
              "ArrowUp",
              "Home",
              "End",
              "Enter",
              " ",
            ].includes(e.key)
          )
            e.preventDefault();
          if (e.key === "ArrowLeft" || e.key === "ArrowDown")
            H(Math.max(0, selected - 1));
          if (e.key === "ArrowRight" || e.key === "ArrowUp")
            H(Math.min(count - 1, selected + 1));
          if (e.key === "Home") H(0);
          if (e.key === "End") H(count - 1);
          if (e.key === "Enter" || e.key === " ") onInspect(selected);
        }}
        onClick={() => onInspect(selected)}
      >
        <svg viewBox="0 0 640 160" preserveAspectRatio="none" aria-hidden>
          <defs>
            <linearGradient id={uid + "fill"} x2="0" y2="1">
              <stop stopColor="var(--studio-a)" stopOpacity=".32" />
              <stop offset="1" stopColor="var(--studio-a)" stopOpacity=".01" />
            </linearGradient>
            <linearGradient id={uid + "line"}>
              <stop stopColor="var(--studio-a)" />
              <stop offset=".6" stopColor="var(--studio-a)" />
              <stop offset="1" stopColor="var(--studio-b)" />
            </linearGradient>
          </defs>
          {[0, 40, 80, 120, 160].map((y) => (
            <path
              key={y}
              d={"M0 " + y + "h640"}
              stroke="var(--studio-hair)"
              strokeDasharray="3 4"
            />
          ))}
          <path d={path + " L640 160 H0Z"} fill={"url(#" + uid + "fill)"} />
          <path
            d={path}
            stroke={"url(#" + uid + "line)"}
            vectorEffect="non-scaling-stroke"
            strokeWidth="2"
            fill="none"
          />
        </svg>
        <i style={{ left: pct + "%", top: points[selected]!.y / 1.6 + "%" }} />
        {day !== null && (
          <aside
            style={{ left: pct + "%", transform: "translateX(-" + pct + "%)" }}
          >
            {dates[selected]} <b>{detail}</b>
          </aside>
        )}
      </div>
      <div className="atlas-axis">
        {Array.from({ length: Math.min(5, count) }, (_, i) => (
          <small key={i}>
            {
              dates[
                Math.round(
                  ((count - 1) * i) / Math.max(1, Math.min(4, count - 1)),
                )
              ]
            }
          </small>
        ))}
      </div>
    </SettingsPreview>
  );
}
export function SettingsShare({
  name,
  icon,
  ratio,
  value,
  onInspect,
}: {
  name: string;
  icon: ReactNode;
  ratio: number;
  value: string;
  onInspect: () => void;
}) {
  const percent = Math.min(1, Math.max(0, ratio || 0)) * 100;
  return (
    <button className="atlas-share" type="button" onClick={onInspect}>
      {icon}
      <b>{name}</b>
      <span>
        <i style={{ width: percent + "%" }} />
      </span>
      <small>{Math.round(percent)}%</small>
      <output>{value}</output>
      <ChevronRight size={14} />
    </button>
  );
}
