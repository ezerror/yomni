"use client";
import { useId, useState } from "react";

export interface ChartDatum {
  label: string;
  value: number;
  detail?: string;
}
export interface ChartPoint extends ChartDatum {
  date?: string;
}
const compact = (value: number) =>
  value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(1)}M`
    : value >= 1_000
      ? `${(value / 1_000).toFixed(1)}K`
      : String(value);
const palette = [
  "var(--yomni-accent)",
  "#35a782",
  "#db9451",
  "#a775dc",
  "#58abc4",
  "#dc6e87",
];

export function AreaChart({
  data,
  unit = "",
  emptyLabel = "No data",
  maxPoints = 60,
  formatValue = compact,
  peakLabel = "max",
}: {
  data: readonly ChartPoint[];
  unit?: string;
  emptyLabel?: string;
  maxPoints?: number;
  formatValue?: (value: number) => string;
  peakLabel?: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const gradientId = useId().replace(/:/g, "");
  const points = data.slice(-maxPoints);
  if (!points.length)
    return <div className="yomni-usage-chart-empty">{emptyLabel}</div>;
  const max = Math.max(1, ...points.map((point) => point.value));
  const x = (index: number) => (index / Math.max(1, points.length - 1)) * 100;
  const y = (point: ChartPoint) => 44 - (point.value / max) * 38;
  const line = points
    .map((point, index) => `${index ? "L" : "M"}${x(index)},${y(point)}`)
    .join(" ");
  const selected = active === null ? null : points[active];
  return (
    <div className="yomni-token-usage-trend">
      <svg
        viewBox="0 0 100 48"
        preserveAspectRatio="none"
        role="img"
        aria-label={unit ? `${unit} trend` : "Trend"}
        onPointerLeave={() => setActive(null)}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--yomni-accent)" stopOpacity=".28" />
            <stop offset="1" stopColor="var(--yomni-accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`${line} L100,48 L0,48 Z`} fill={`url(#${gradientId})`} />
        <path
          d={line}
          fill="none"
          stroke="var(--yomni-accent)"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
        {points.map((point, index) => (
          <circle
            key={`${point.label}-${index}`}
            cx={x(index)}
            cy={y(point)}
            r={active === index ? 1.8 : 1.2}
            className="yomni-token-usage-trend-point"
            onPointerEnter={() => setActive(index)}
          />
        ))}
      </svg>
      <div className="yomni-token-usage-trend-axis">
        <span>{points[0]!.label}</span>
        <b>
          {formatValue(max)} {peakLabel}
        </b>
        <span>{points.at(-1)!.label}</span>
      </div>
      {selected && (
        <div
          className="yomni-token-usage-trend-tooltip"
          style={{ left: `${Math.min(82, Math.max(4, x(active!)))}%` }}
        >
          <strong>{selected.label}</strong>
          <span>
            {formatValue(selected.value)} {unit}
          </span>
          {selected.detail && <small>{selected.detail}</small>}
        </div>
      )}
    </div>
  );
}

export function DonutChart({
  data,
  centerLabel = "Total",
  emptyLabel = "No data",
  formatValue = compact,
}: {
  data: readonly ChartDatum[];
  centerLabel?: string;
  emptyLabel?: string;
  formatValue?: (value: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const items = [...data]
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value);
  const total = items.reduce((sum, item) => sum + item.value, 0);
  if (!total) return <div className="yomni-usage-chart-empty">{emptyLabel}</div>;
  let consumed = 0;
  return (
    <div className="yomni-usage-donut">
      <div className="yomni-usage-donut-plot">
        <svg viewBox="0 0 140 140" role="img" aria-label={centerLabel}>
          <circle
            cx="70"
            cy="70"
            r="48"
            fill="none"
            stroke="var(--yomni-soft)"
            strokeWidth="17"
          />
          {items.map((item, i) => {
            const fraction = item.value / total;
            const offset = consumed;
            consumed += fraction;
            return (
              <circle
                key={item.label}
                cx="70"
                cy="70"
                r="48"
                fill="none"
                stroke={palette[i % palette.length]}
                strokeWidth="17"
                strokeDasharray={`${fraction * 301.6} ${301.6 - fraction * 301.6}`}
                strokeDashoffset={-offset * 301.6}
                transform="rotate(-90 70 70)"
                className={`yomni-usage-donut-segment${hover !== null && hover !== i ? " yomni-usage-donut-dim" : ""}`}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            );
          })}
          <text
            x="70"
            y="67"
            textAnchor="middle"
            className="yomni-usage-donut-value"
          >
            {formatValue(total)}
          </text>
          <text
            x="70"
            y="83"
            textAnchor="middle"
            className="yomni-usage-donut-label"
          >
            {centerLabel}
          </text>
        </svg>
      </div>
      <div className="yomni-usage-donut-legend">
        {items.map((item, i) => (
          <div
            key={item.label}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
          >
            <i style={{ background: palette[i % palette.length] }} />
            <span>{item.label}</span>
            <strong>{((item.value / total) * 100).toFixed(1)}%</strong>
          </div>
        ))}
      </div>
    </div>
  );
}

export function BarChart({
  data,
  emptyLabel = "No data",
  formatValue = compact,
}: {
  data: readonly ChartDatum[];
  emptyLabel?: string;
  formatValue?: (value: number) => string;
}) {
  if (!data.length)
    return <div className="yomni-usage-chart-empty">{emptyLabel}</div>;
  const total = data.reduce((sum, item) => sum + item.value, 0);
  return (
    <div className="yomni-usage-share-bars">
      {data.map((item) => (
        <div key={item.label}>
          <span>{item.label}</span>
          <div>
            <i
              style={{ width: `${total ? (item.value / total) * 100 : 0}%` }}
            />
          </div>
          <b>{formatValue(item.value)}</b>
        </div>
      ))}
    </div>
  );
}

export function ColumnChart({
  data,
  emptyLabel = "No data",
}: {
  data: readonly ChartDatum[];
  emptyLabel?: string;
}) {
  if (!data.length)
    return <div className="yomni-usage-chart-empty">{emptyLabel}</div>;
  const total = data.reduce((sum, item) => sum + item.value, 0);
  return (
    <div className="yomni-usage-effort-bars">
      {data.map((item, index) => {
        const share = total ? (item.value / total) * 100 : 0;
        return (
          <div
            key={item.label}
            style={{
              height: `${Math.max(28, share)}%`,
              background: `color-mix(in srgb, ${palette[index % palette.length]} 72%, transparent)`,
            }}
          >
            <span>{item.label}</span>
            <b>{Math.round(share)}%</b>
          </div>
        );
      })}
    </div>
  );
}
