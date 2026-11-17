"use client";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronRight, LoaderCircle } from "./icons.js";
import { cx, useUiReducedMotion } from "./provider.js";
import { contextUsageSummary } from "./context-usage-data.js";
import { contextUsageComposition } from "./context-usage-composition.js";
import type { AgentContextUsageProps } from "./agent-context-usage.js";
import { contextDotMotion } from "./context-dot-motion.js";
const format = (value: number) => Math.round(value).toLocaleString("en-US");

// The cell height and translation step must match; absolute columns cannot shrink.
function ContextDigit({ digit }: { digit: number }) {
  const [position, setPosition] = useState(0);
  useEffect(() => setPosition(digit), [digit]);
  return (
    <span className="yomni-context-digit">
      <span
        className="yomni-context-digit-column"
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
  if (reduced) return <span className="yomni-context-number">{label}</span>;
  return (
    <span
      className={cx("yomni-context-number", rolling && "is-rolling")}
      aria-label={label}
    >
      <span className="yomni-context-number-sizer" aria-hidden="true">
        {label}
      </span>
      <span aria-hidden="true" className="yomni-context-glyphs">
        {[...label].map((char, index) =>
          /\d/.test(char) ? (
            <ContextDigit key={label.length - index} digit={Number(char)} />
          ) : (
            <span className="yomni-context-symbol" key={label.length - index}>
              {char}
            </span>
          ),
        )}
      </span>
    </span>
  );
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
  const bars = useRef<Record<string, HTMLSpanElement | null>>({});
  const dots = useRef<Record<string, HTMLSpanElement | null>>({});
  const motion = useRef<ReturnType<typeof contextDotMotion> | null>(null);
  const expandedRef = useRef(false);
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
  ].map((part) => ({ ...part, color: `var(--yomni-context-${part.id})` }));
  const parts = composition
    ? composition.groups.map((group) => ({
        ...group,
        color: `var(--yomni-context-source-${group.id})`,
        detail: "",
      }))
    : fallbackParts;
  const detailParts = composition
    ? composition.detail.map((part) => ({
        ...part,
        detail: "",
        color: `var(--yomni-context-source-${part.group})`,
      }))
    : parts;
  const denominator = Math.max(data.total, data.budget, 1);
  useEffect(() => {
    if (reduced) motion.current?.cancel();
    return () => motion.current?.cancel();
  }, [reduced]);
  const toggle = () => {
    const next = !expandedRef.current;
    expandedRef.current = next;
    if (!reduced) {
      motion.current ??= contextDotMotion();
      motion.current.start(
        parts.flatMap((part) => {
          const bar = bars.current[part.id],
            dot = dots.current[part.id];
          return bar && dot && bar.getBoundingClientRect().width > 0
            ? [{ id: part.id, bar, dot }]
            : [];
        }),
        next,
      );
    }
    setExpanded(next);
  };
  return (
    <div
      className={cx(
        "yomni-context-window",
        expanded && "is-expanded",
        warning && "is-warning",
        compacting && "is-compacting",
        reduced && "is-reduced",
        className,
      )}
    >
      <button
        type="button"
        className="yomni-context-head"
        aria-expanded={expanded}
        aria-controls={detailId}
        onClick={toggle}
      >
        <span className="yomni-context-heading">
          <span className="yomni-context-name">
            {t("上下文窗口", "Context window")}
            <ChevronRight size={12} aria-hidden="true" />
          </span>
          <span className="yomni-context-model">{model}</span>
        </span>
        <span className="yomni-context-reading">
          <span className="yomni-context-used">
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
          <span className="yomni-context-percent">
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
      <div className="yomni-context-bar-wrap">
        <div
          className="yomni-context-bar"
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
              className={`yomni-context-segment yomni-context-part-${part.id}`}
              style={{
                flexGrow: part.value / denominator,
                background: part.color,
              }}
            />
          ))}
          <span
            className="yomni-context-free"
            style={{
              flexGrow: Math.max(0, data.budget - data.total) / denominator,
            }}
          />
        </div>
        {data.budget > 0 && (
          <span className="yomni-context-limit">
            {t("有效预算上限", "Input budget limit")}
          </span>
        )}
      </div>
      {composition && (
        <ul
          className="yomni-context-summary"
          aria-label={t("上下文来源占比", "Context composition")}
        >
          {composition.groups.map((group) => (
            <li key={group.id}>
              <span
                ref={(node) => {
                  dots.current[group.id] = node;
                }}
                className="yomni-context-dot"
                style={{ background: `var(--yomni-context-source-${group.id})` }}
                aria-hidden="true"
              />
              <span>{group.label}</span>
              <span className="yomni-context-summary-percent">
                {group.percent === undefined
                  ? "—"
                  : `${group.percent.toFixed(1)}%`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!composition && (
        <div className="yomni-context-source-caption">
          {t(
            "此请求未记录来源明细",
            "Source breakdown unavailable for this request",
          )}
        </div>
      )}
      <div
        className="yomni-context-details"
        id={detailId}
        inert={!expanded}
        aria-hidden={!expanded}
      >
        <div>
          {composition && (
            <div className="yomni-context-source-caption">
              {t(
                "分类为估算，占比以有效预算为分母",
                "Estimated categories, percentages of the input budget",
              )}
            </div>
          )}
          <ul className="yomni-context-list">
            {detailParts.map((part) => (
              <li key={part.id} className="yomni-context-row">
                <span
                  ref={(node) => {
                    if (!composition) dots.current[part.id] = node;
                  }}
                  className="yomni-context-dot"
                  style={{ background: part.color }}
                  aria-hidden="true"
                />
                <span className="yomni-context-label">
                  <b>{part.label}</b>
                  <span>{part.detail}</span>
                </span>
                <span className="yomni-context-tokens">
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
            <div className="yomni-context-cache-rate">
              <span>{t("输入缓存命中率", "Input cache hit rate")}</span>
              <span>
                {(data.input > 0 ? (data.cache / data.input) * 100 : 0).toFixed(
                  1,
                )}
                %
              </span>
            </div>
          )}
          <p className="yomni-context-note">
            {t(
              "以最近一次请求为准，缓存已计入输入。预算已预留输出空间；超出输入预算时由执行器按需压缩。",
              "Latest request counts. Cache is included in input. The budget reserves output space; the executor compacts when input exceeds its budget.",
            )}
          </p>
        </div>
      </div>
      <div
        className={cx(
          "yomni-context-footer-reveal",
          (expanded || warning || compacting) && "is-visible",
        )}
        inert={!(expanded || warning || compacting)}
        aria-hidden={!(expanded || warning || compacting)}
      >
        <div className="yomni-context-footer-clip">
          <div className="yomni-context-footer">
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
            <span className="yomni-context-status" role="status">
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
        </div>
      </div>
    </div>
  );
}
