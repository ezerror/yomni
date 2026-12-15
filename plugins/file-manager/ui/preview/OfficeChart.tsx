import React from "react";
import {
  all,
  attr,
  child,
  fill,
  first,
  relatedXml,
  type Source,
} from "./office-layout";

const colors = ["#47779e", "#299085", "#e2a647", "#c96551"];
function seriesData(ser: Element, index: number) {
  const points = new Map(
    all(ser, "dPt").map((p) => [
      Number(attr(child(p, "idx"))),
      fill(child(p, "spPr")),
    ]),
  );
  const values = all(child(ser, "val"), "pt").map((p) => ({
    index: Number(attr(p, "idx")),
    value: Number(first(p, "v")?.textContent),
  }));
  const categories = new Map(
    all(child(ser, "cat"), "pt").map((p) => [
      Number(attr(p, "idx")),
      first(p, "v")?.textContent,
    ]),
  );
  const labels = child(ser, "dLbls") ?? child(ser.parentElement, "dLbls");
  const percent =
    attr(first(labels, "numFmt"), "formatCode").includes("%") ||
    first(child(ser, "val"), "formatCode")?.textContent?.includes("%");
  return {
    name: first(child(ser, "tx"), "v")?.textContent,
    color: fill(child(ser, "spPr")) ?? colors[index % colors.length],
    points,
    categories,
    values,
    percent,
    labels: attr(first(labels, "showVal")) === "1" || !labels,
  };
}
export function OfficeChart({
  source,
  node,
  width: w,
  height: h,
  unavailable,
}: {
  source: Source;
  node: Element;
  width: number;
  height: number;
  unavailable: string;
}) {
  const data = React.useMemo(() => relatedXml(source, node), [source, node]);
  const plot = first(data?.doc, "plotArea");
  const bar = child(plot, "barChart");
  const title = all(first(data?.doc, "title"), "t")
    .map((n) => n.textContent)
    .join("");
  const series = all(bar, "ser").map(seriesData);
  const vals = series.flatMap((s) => s.values.map((v) => v.value));
  if (
    !bar ||
    !vals.length ||
    vals.length > 250 ||
    !vals.every(Number.isFinite) ||
    series.some(
      (s) =>
        !s.values.length ||
        s.values.some(
          (p) => !Number.isInteger(p.index) || p.index < 0 || p.index > 500,
        ),
    ) ||
    all(plot, "ser").length !== series.length ||
    /stacked/i.test(attr(child(bar, "grouping")))
  )
    return (
      <div className="office-chart-missing">
        {title} {unavailable}
      </div>
    );
  const count =
    Math.max(...series.flatMap((s) => s.values.map((v) => v.index))) + 1;
  const horizontal = attr(child(bar, "barDir")) === "bar";
  const low = Math.min(0, ...vals),
    high = Math.max(0, ...vals);
  const font = Math.max(10, Math.min(15, w / 29, h / 14));
  const top = title ? font * 2.4 : font * 0.5;
  const left = horizontal ? font * 4 : font;
  const right = horizontal ? font * 4.5 : font;
  const bottom = horizontal ? font : font * 1.9;
  const length = horizontal ? w - left - right : h - top - bottom - font * 1.5;
  const group = (horizontal ? h - top - bottom : w - left - right) / count;
  const thickness = (group * 0.72) / series.length;
  const scale = (value: number) => (length * (value - low)) / (high - low || 1);
  const base = horizontal ? left + scale(0) : h - bottom - scale(0);
  return (
    <svg
      className="office-chart"
      width={w}
      height={h}
      viewBox={"0 0 " + w + " " + h}
      role="img"
      aria-label={title || series.map((s) => s.name).join(" ")}
      fontSize={font}
      fill="#183141"
    >
      {title && (
        <text
          x={w / 2}
          y={font * 1.4}
          textAnchor="middle"
          fontSize={font * 1.12}
          fontWeight="bold"
        >
          {title}
        </text>
      )}
      <line
        x1={horizontal ? base : left}
        x2={horizontal ? base : w - right}
        y1={horizontal ? top : base}
        y2={horizontal ? h - bottom : base}
        stroke="#b5c2c4"
      />
      {series.map((s, i) =>
        s.values.map(({ value, index }) => {
          const center = (horizontal ? top : left) + group * (index + 0.5);
          const pos = center + thickness * (i - series.length / 2);
          const end = horizontal
            ? left + scale(value)
            : h - bottom - scale(value);
          const start = Math.min(base, end);
          const size = Math.abs(end - base);
          const label = s.percent
            ? (value * 100).toFixed(1) + "%"
            : value.toLocaleString("en-US", { maximumFractionDigits: 2 });
          const category = s.categories.get(index) ?? String(index + 1);
          return (
            <g key={i + "-" + index}>
              <title>
                {category} · {s.name} {label}
              </title>
              {!i && (
                <text
                  x={horizontal ? left - 8 : center}
                  y={horizontal ? center + font * 0.35 : h - font * 0.5}
                  textAnchor={horizontal ? "end" : "middle"}
                  fill="#5f7482"
                >
                  {category}
                </text>
              )}
              <rect
                x={horizontal ? start : pos}
                y={horizontal ? pos : start}
                rx={1.8}
                width={horizontal ? size : Math.max(0.1, thickness - 1)}
                height={horizontal ? Math.max(0.1, thickness - 1) : size}
                fill={s.points.get(index) ?? s.color}
              />
              {s.labels && (
                <text
                  fontWeight={600}
                  x={horizontal ? Math.max(base, end) + 5 : pos + thickness / 2}
                  y={
                    horizontal
                      ? pos + thickness / 2 + font * 0.34
                      : Math.min(base, end) - 5
                  }
                  textAnchor={horizontal ? "start" : "middle"}
                >
                  {label}
                </text>
              )}
            </g>
          );
        }),
      )}
    </svg>
  );
}
