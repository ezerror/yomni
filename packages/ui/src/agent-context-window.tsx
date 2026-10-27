"use client";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { cx, useUiReducedMotion } from "./provider.js";
import { contextUsageSummary } from "./context-usage-data.js";
import { contextUsageComposition } from "./context-usage-composition.js";
import type { AgentContextUsageProps } from "./agent-context-usage.js";
const format = (value: number) => Math.round(value).toLocaleString("en-US");

// The cell height and translation step must match; absolute columns cannot shrink.
function ContextDigit({ digit }: { digit: number }) {
  const [position, setPosition] = useState(0);
  useEffect(() => setPosition(digit), [digit]);
  return (
    <span className="mu-context-digit">
      <span
        className="mu-context-digit-column"
        style={{
          transform: "translateY(-" + position + "lh)",
        }}
      >
        {Array.from({ length: 10 }, (_, n) => (
          <span key={n}>{n}</span>
        ))}
      </span>
    </span>
  );
}
function ContextNumber({
  value,
  decimal = false,
  compact = false,
}: {
  value: number;
  decimal?: boolean;
  compact?: boolean;
}) {
  const label = decimal
    ? value.toFixed(1)
    : compact && value >= 1000
      ? (value / 1000).toFixed(1) + "K"
      : format(value);
  const reduced = useUiReducedMotion();
  const [settledLabel, setSettledLabel] = useState<string | null>(null);
  const rolling = !reduced && settledLabel !== label;
  useEffect(() => {
    if (reduced) return;
    const timer = setTimeout(() => setSettledLabel(label), 500);
    return () => clearTimeout(timer);
  }, [label, reduced]);
  if (reduced) return <span className="mu-context-number">{label}</span>;
  return (
    <span
      className={cx("mu-context-number", rolling && "is-rolling")}
      aria-label={label}
    >
      <span className="mu-context-number-sizer" aria-hidden="true">
        {label}
      </span>
      <span aria-hidden="true" className="mu-context-glyphs">
        {[...label].map((char, index) =>
          /\d/.test(char) ? (
            <ContextDigit key={label.length - index} digit={Number(char)} />
          ) : (
            <span className="mu-context-symbol" key={label.length - index}>
              {char}
            </span>
          ),
        )}
      </span>
    </span>
  );
}
interface Flight {
  id: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  color: string;
  delay: number;
}

/** Cue-inspired disclosure, using actual request categories instead of demo data. */
export function AgentContextWindow({
  context,
  compacting = false,
  model,
  locale = "zh",
  className,
}: AgentContextUsageProps) {
  const t = (cn: string, en: string) => (locale === "en" ? en : cn);
  const data = contextUsageSummary(context);
  const composition = contextUsageComposition(context, locale);
  const percent = composition?.percent ?? data.percent;
  const [expanded, setExpanded] = useState(false);
  const [flights, setFlights] = useState<Flight[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const bars = useRef<Record<string, HTMLSpanElement | null>>({});
  const dots = useRef<Record<string, HTMLSpanElement | null>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reduced = useUiReducedMotion();
  const detailId = useId();
  const warning = data.budget > 0 && data.percent >= 85;
  const fallbackParts = [
    ...(data.cache === undefined
      ? []
      : [
          {
            id: "cache",
            label: t("缓存输入", "Cached input"),
            detail: t("已包含在输入中", "Included in input"),
            value: data.cache,
          },
        ]),
    {
      id: "input",
      label:
        data.cache === undefined
          ? t("本轮输入", "Round input")
          : t("其他输入", "Other input"),
      detail: data.estimated
        ? t("本地估算", "Local estimate")
        : data.cache === undefined
          ? t("含缓存，未单独报告", "Cache not reported separately")
          : t("不含缓存部分", "Excluding cache"),
      value: data.input - (data.cache ?? 0),
    },
    {
      id: "output",
      label: t("本轮输出", "Round output"),
      detail: t("含推理，不重复计数", "Includes reasoning once"),
      value: data.output,
    },
  ].map((part) => ({ ...part, color: `var(--mu-context-${part.id})` }));
  const parts = composition
    ? composition.groups.map((group) => ({
        ...group,
        color: `var(--mu-context-source-${group.id})`,
        detail: "",
      }))
    : fallbackParts;
  const detailParts = composition
    ? composition.detail.map((part) => ({
        ...part,
        detail: "",
        color: `var(--mu-context-source-${part.group})`,
      }))
    : parts;
  const denominator = Math.max(data.total, data.budget, 1);
  useEffect(() => () => clearTimeout(timer.current), []);
  const toggle = () => {
    clearTimeout(timer.current);
    if (!reduced && root.current) {
      const rect = root.current.getBoundingClientRect();
      const next: Flight[] = [];
      for (const [index, part] of parts.entries()) {
        const bar = bars.current[part.id]?.getBoundingClientRect();
        const dot = dots.current[part.id]?.getBoundingClientRect();
        if (!bar || !dot || !bar.width) continue;
        const source = expanded ? dot : bar,
          target = expanded ? bar : dot;
        next.push({
          id: part.id,
          color: part.color,
          delay: index * 55,
          x0: source.left + source.width / 2 - rect.left,
          y0: source.top + source.height / 2 - rect.top,
          x1: target.left + target.width / 2 - rect.left,
          y1: target.top + target.height / 2 - rect.top + (expanded ? 0 : 4),
        });
      }
      setFlights(next);
      timer.current = setTimeout(
        () => setFlights([]),
        520 + Math.max(0, parts.length - 1) * 55,
      );
    } else setFlights([]);
    setExpanded(!expanded);
  };
  return (
    <div
      ref={root}
      className={cx(
        "mu-context-window",
        expanded && "is-expanded",
        warning && "is-warning",
        compacting && "is-compacting",
        flights.length > 0 && "is-flying",
        reduced && "is-reduced",
        className,
      )}
    >
      <button
        type="button"
        className="mu-context-head"
        aria-expanded={expanded}
        aria-controls={detailId}
        onClick={toggle}
      >
        <span className="mu-context-heading">
          <span className="mu-context-name">
            {t("上下文窗口", "Context window")}
            <ChevronRight size={12} aria-hidden="true" />
          </span>
          <span className="mu-context-model">{model}</span>
        </span>
        <span className="mu-context-reading">
          <span className="mu-context-used">
            {data.estimated && "≈"}
            <ContextNumber value={data.total} compact />
            <span>
              {" "}
              /{" "}
              {data.budget > 0
                ? data.budget >= 1000
                  ? (data.budget / 1000).toFixed(1) + "K"
                  : format(data.budget)
                : t("预算未知", "Unknown budget")}
            </span>
          </span>
          <span className="mu-context-percent">
            {data.budget > 0 ? (
              <>
                <ContextNumber value={percent} decimal={!!composition} />
                <small>%</small>
              </>
            ) : (
              "—"
            )}
          </span>
        </span>
      </button>
      <div className="mu-context-bar-wrap">
        <div
          className="mu-context-bar"
          role="progressbar"
          aria-label={t("上下文占用", "Context usage")}
          aria-valuemin={0}
          aria-valuemax={100}
          {...(data.budget > 0
            ? { "aria-valuenow": Math.min(100, percent) }
            : {})}
          aria-valuetext={
            data.budget > 0 ? `${percent}%` : t("预算未知", "Unknown budget")
          }
        >
          {parts.map((part) => (
            <span
              key={part.id}
              ref={(node) => {
                bars.current[part.id] = node;
              }}
              className={`mu-context-segment mu-context-part-${part.id}`}
              style={{
                flexGrow: part.value / denominator,
                background: part.color,
              }}
            />
          ))}
          <span
            className="mu-context-free"
            style={{
              flexGrow: Math.max(0, data.budget - data.total) / denominator,
            }}
          />
        </div>
        {data.budget > 0 && (
          <span className="mu-context-limit">
            {t("有效预算上限", "Input budget limit")}
          </span>
        )}
      </div>
      {composition && (
        <ul
          className="mu-context-summary"
          aria-label={t("上下文来源占比", "Context composition")}
        >
          {composition.groups.map((group) => (
            <li key={group.id}>
              <span
                ref={(node) => {
                  dots.current[group.id] = node;
                }}
                className="mu-context-dot"
                style={{ background: `var(--mu-context-source-${group.id})` }}
                aria-hidden="true"
              />
              <span>{group.label}</span>
              <span className="mu-context-summary-percent">
                {group.percent === undefined
                  ? "—"
                  : `${group.percent.toFixed(1)}%`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="mu-context-source-caption">
        {composition
          ? t(
              "分类为估算，占比以有效预算为分母",
              "Estimated categories, percentages of the input budget",
            )
          : t(
              "此请求未记录来源明细",
              "Source breakdown unavailable for this request",
            )}
      </div>
      <div
        className="mu-context-details"
        id={detailId}
        inert={!expanded}
        aria-hidden={!expanded}
      >
        <div>
          <ul className="mu-context-list">
            {detailParts.map((part, index) => (
              <li
                key={part.id}
                className="mu-context-row"
                style={{ "--row-delay": `${index * 55}ms` } as CSSProperties}
              >
                <span
                  ref={(node) => {
                    if (!composition) dots.current[part.id] = node;
                  }}
                  className="mu-context-dot"
                  style={{ background: part.color }}
                  aria-hidden="true"
                />
                <span className="mu-context-label">
                  <b>{part.label}</b>
                  <span>{part.detail}</span>
                </span>
                <span className="mu-context-tokens">
                  <ContextNumber value={part.value} />
                  {composition && data.budget > 0 && (
                    <small>
                      {((part.value / data.budget) * 100).toFixed(1)}%
                    </small>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {data.cache !== undefined && (
            <div className="mu-context-cache-rate">
              <span>{t("输入缓存命中率", "Input cache hit rate")}</span>
              <span>
                {(data.input > 0 ? (data.cache / data.input) * 100 : 0).toFixed(
                  1,
                )}
                %
              </span>
            </div>
          )}
          <p className="mu-context-note">
            {t(
              "以最近一次请求为准，缓存已计入输入。预算已预留输出空间；超出输入预算时由执行器按需压缩。",
              "Latest request counts. Cache is included in input. The budget reserves output space; the executor compacts when input exceeds its budget.",
            )}
          </p>
        </div>
      </div>
      <div className="mu-context-footer">
        <span>
          {data.budget <= 0 ? (
            t("未提供预算", "Budget unavailable")
          ) : (
            <>
              <ContextNumber value={data.overBudget || data.remaining} />
              <span>
                {data.overBudget
                  ? t(" 超出预算", " over budget")
                  : t(" 剩余", " left")}
              </span>
            </>
          )}
        </span>
        <span className="mu-context-status" role="status">
          {compacting ? (
            <>
              <LoaderCircle size={12} aria-hidden="true" />
              {t("正在压缩上下文…", "Compacting context…")}
            </>
          ) : warning ? (
            t("接近预算上限", "Near budget limit")
          ) : data.estimated ? (
            t("估算用量", "Estimated usage")
          ) : (
            t("模型返回用量", "Provider usage")
          )}
        </span>
      </div>
      {flights.map((flight) => (
        <i
          key={`${flight.id}-${expanded}`}
          className="mu-context-flight"
          aria-hidden="true"
          style={
            {
              background: flight.color,
              "--x0": `${flight.x0}px`,
              "--y0": `${flight.y0}px`,
              "--x1": `${flight.x1}px`,
              "--y1": `${flight.y1}px`,
              "--flight-delay": `${flight.delay}ms`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
