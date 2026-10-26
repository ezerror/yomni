import { useTranslation } from "react-i18next";
import type { RunMetrics } from "@anypal/contracts";
import { formatTokens } from "./RunStatistics";
import { contextOccupancy } from "./context-usage";

/** Last prepared request, not cumulative billing usage. Cache is a subset of input. */
export function ContextUsage({
  context,
  compacting,
}: {
  context?: RunMetrics["context"];
  compacting?: boolean;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  if (!context) return null;
  const occupancy = contextOccupancy(context);
  const percent = occupancy.percent;
  const usage = context?.usage;
  const rows = context
    ? [
        [
          occupancy.estimated
            ? zh
              ? "上下文估算"
              : "Estimated context"
            : zh
              ? "上下文占用"
              : "Context occupancy",
          `${occupancy.estimated ? "≈" : ""}${formatTokens(occupancy.total)}`,
        ],
        [
          zh ? "有效输入预算" : "Input budget",
          formatTokens(context.inputBudget),
        ],
        [
          zh ? "本轮输出" : "Round output",
          `${occupancy.estimated ? "≈" : ""}${formatTokens(occupancy.output)}`,
        ],
        ...(usage
          ? [
              [
                zh ? "本轮输入（含缓存）" : "Round input (including cache)",
                formatTokens(usage.inputTokens),
              ],
              [
                zh ? "缓存命中" : "Cache read",
                formatTokens(usage.cacheReadTokens ?? 0),
              ],
              [
                zh ? "缓存命中率" : "Cache hit rate",
                `${usage.inputTokens ? (((usage.cacheReadTokens ?? 0) / usage.inputTokens) * 100).toFixed(1) : 0}%`,
              ],
            ]
          : []),
      ]
    : [];
  return (
    <div
      className={`context-usage ${compacting ? "compacting" : ""} ${(percent ?? 0) >= 85 ? "near-limit" : ""}`}
    >
      <button type="button" aria-label={zh ? "上下文占用" : "Context usage"}>
        <svg viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="13" className="context-track" />
          <circle
            cx="16"
            cy="16"
            r="13"
            className="context-fill"
            pathLength="100"
            strokeDasharray={`${Math.min(100, percent ?? 0)} 100`}
          />
        </svg>
        <span>
          {compacting ? "…" : percent === undefined ? "—" : `${percent}%`}
        </span>
      </button>
      <div className="context-tooltip" role="tooltip">
        <strong>
          {compacting
            ? zh
              ? "正在压缩上下文"
              : "Compacting context"
            : zh
              ? "当前上下文"
              : "Current context"}
        </strong>
        {rows.map(([label, value]) => (
          <div key={label}>
            <span>{label}</span>
            <span>{value}</span>
          </div>
        ))}
        <small>
          {zh
            ? "优先采用模型返回用量；未返回时为估算。缓存计入上下文，预算已预留输出空间。"
            : "Uses provider counts when available, otherwise an estimate. Cached input occupies context; the budget reserves output capacity."}
        </small>
      </div>
    </div>
  );
}
