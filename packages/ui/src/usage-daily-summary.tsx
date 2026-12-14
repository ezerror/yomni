import { useId, useState } from "react";
import { ArrowUpRight, ChevronDown } from "./icons.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { IconButton } from "./primitives.js";
import { Tooltip } from "./tooltip.js";

export interface UsageValue {
  usd: number;
  priced: number;
  unpriced: number;
}

/** Reference USD equivalent only. Never render missing rates as zero. */
export function formatUsageValue(
  value: UsageValue | undefined,
  locale: string,
  display: "full" | "compact" = "full",
) {
  if (!value || (!value.priced && !value.unpriced)) return "—";
  const zh = locale.startsWith("zh");
  if (!value.priced) return zh ? "未定价" : "Unpriced";
  const usd = value.usd;
  const formatted =
    usd > 0 && usd < 0.0001
      ? "<$0.0001"
      : new Intl.NumberFormat(locale, {
          style: "currency",
          currency: "USD",
          currencyDisplay: "narrowSymbol",
          notation:
            display === "compact" && usd >= 1000 ? "compact" : "standard",
          minimumFractionDigits: 2,
          maximumFractionDigits: usd < 1 ? 4 : 2,
        }).format(usd);
  return value.unpriced && display === "full"
    ? formatted + (zh ? " · 部分" : " · Partial")
    : formatted;
}

export interface UsageToday {
  value?: UsageValue;
  date?: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  groups?: readonly {
    name: string;
    tokens: number;
    models: readonly { name: string; tokens: number }[];
  }[];
}

const messages = {
  en: {
    today: "Today",
    total: "Total tokens",
    cost: "Est. API value",
    costHint:
      "Standard USD rates for priced models. Subscription value is not an additional charge.",
    input: "Input",
    output: "Output",
    read: "Cache read",
    write: "Cache write",
    reasoning: "Reasoning",
    other: "Other runs",
    loading: "Loading…",
    error: "Couldn't load today's usage. Try refreshing.",
    details: "Open usage statistics",
    expand: "Expand today's usage",
    collapse: "Collapse today's usage",
  },
  zh: {
    today: "今日",
    total: "Token 总量",
    cost: "API 估值",
    costHint: "按已定价模型的标准美元单价折算。订阅用量不代表额外扣款。",
    input: "输入",
    output: "输出",
    read: "缓存读取",
    write: "缓存写入",
    reasoning: "推理",
    other: "其他运行",
    loading: "正在加载…",
    error: "无法读取今日用量，请刷新重试。",
    details: "打开用量统计",
    expand: "展开今日用量",
    collapse: "收起今日用量",
  },
};

export function UsageDailySummary({
  locale,
  now,
  today,
  loading,
  error,
  onDetails,
}: {
  locale: "en" | "zh";
  now: number;
  today: UsageToday | undefined;
  loading: boolean;
  error: boolean;
  onDetails(): void;
}) {
  const contentId = useId();
  const [expanded, setExpanded] = useState(true);
  const copy = messages[locale];
  const language = locale === "zh" ? "zh-CN" : "en";
  const date = today?.date ? new Date(`${today.date}T12:00:00`) : now;
  const exact = new Intl.NumberFormat(language);
  const compact = new Intl.NumberFormat(language, {
    notation: "compact",
    ...(locale === "zh"
      ? { maximumFractionDigits: 1 }
      : { maximumSignificantDigits: 3 }),
  });
  const tokenCount = (count: number) => (
    <>
      <span aria-hidden="true">{compact.format(count)}</span>
      <span className="yomni-visually-hidden">{exact.format(count)}</span>
    </>
  );
  const breakdown = today
    ? ([
        ["input", copy.input, today.inputTokens],
        ["output", copy.output, today.outputTokens],
        ["read", copy.read, today.cacheReadTokens ?? 0],
        ["write", copy.write, today.cacheWriteTokens ?? 0],
        ["reasoning", copy.reasoning, today.reasoningTokens ?? 0],
      ] as const)
    : [];
  const toggleLabel = expanded ? copy.collapse : copy.expand;

  return (
    <section className="yomni-usage-today" aria-busy={loading}>
      <header className="yomni-usage-today-heading">
        <strong>{copy.today}</strong>
        <time dateTime={today?.date}>
          {new Intl.DateTimeFormat(language, {
            month: "short",
            day: "numeric",
          }).format(date)}
        </time>
        <div className="yomni-usage-today-actions">
          <Tooltip content={copy.details}>
            <IconButton
              aria-label={copy.details}
              onClick={onDetails}
              variant="ghost"
              size="icon"
            >
              <ArrowUpRight size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
          <Tooltip content={toggleLabel}>
            <IconButton
              aria-label={toggleLabel}
              aria-controls={contentId}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              variant="ghost"
              size="icon"
            >
              <ChevronDown size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
        </div>
      </header>
      <div
        className="yomni-usage-today-content"
        id={contentId}
        hidden={!expanded}
      >
        {today && (
          <>
            <dl className="yomni-usage-today-metrics">
              <div className="yomni-usage-total">
                <dt>{copy.total}</dt>
                <dd>{tokenCount(today.tokens)}</dd>
              </div>
              <div className="yomni-usage-cost">
                <dt>{copy.cost}</dt>
                <dd>
                  <Tooltip content={copy.costHint}>
                    <span tabIndex={0}>
                      {formatUsageValue(today.value, language)}
                    </span>
                  </Tooltip>
                </dd>
              </div>
            </dl>
            <div className="yomni-usage-token-share" aria-hidden="true">
              {breakdown
                .filter(([, , value]) => value > 0)
                .map(([kind, , value]) => (
                  <span
                    key={kind}
                    data-kind={kind}
                    style={{ flexGrow: value }}
                  />
                ))}
            </div>
            <dl className="yomni-usage-token-breakdown">
              {breakdown.map(([kind, label, value]) => (
                <div key={kind} data-kind={kind}>
                  <dt>{label}</dt>
                  <dd>{tokenCount(value)}</dd>
                </div>
              ))}
            </dl>
            {!!today.groups?.length && (
              <ul className="yomni-usage-groups">
                {today.groups.map((group) => (
                  <li key={group.name}>
                    <div className="yomni-usage-group-heading">
                      <ModelBrandIcon
                        model={group.models[0]?.name ?? group.name}
                        size={15}
                      />
                      <strong>{group.name || copy.other}</strong>
                      <span>{tokenCount(group.tokens)}</span>
                    </div>
                    <ul>
                      {group.models.map((model) => (
                        <li className="yomni-usage-model" key={model.name}>
                          <ModelBrandIcon model={model.name} size={12} />
                          <span>{model.name}</span>
                          <span>{tokenCount(model.tokens)}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {(error || !today) && (
          <span className="yomni-usage-notice" role="status">
            {error ? copy.error : copy.loading}
          </span>
        )}
      </div>
    </section>
  );
}
