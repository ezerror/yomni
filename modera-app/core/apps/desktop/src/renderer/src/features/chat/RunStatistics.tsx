import { Database, Gauge, Repeat, Sigma, Timer } from "@modera/ui/icons";
import { useTranslation } from "react-i18next";
import type { RunMetrics } from "@modera/contracts";
import { ModelBrandIcon } from "../../components/ModelBrandIcon";

export function formatTokens(value: number): string {
  return value >= 1000000
    ? `${(value / 1000000).toFixed(2)}M`
    : value >= 1000
      ? `${(value / 1000).toFixed(1)}K`
      : String(value);
}

export function RunStatistics({
  metrics,
  cumulative = false,
  compact = false,
  speedOverride,
}: {
  readonly metrics: RunMetrics;
  readonly cumulative?: boolean;
  readonly compact?: boolean;
  readonly speedOverride?: number;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const { usage, durationMs } = metrics;
  const estimated = metrics.usageSource === "estimate";
  const prefix = estimated ? "≈" : "";
  const speed =
    speedOverride ??
    (durationMs > 0 ? usage.outputTokens / (durationMs / 1000) : 0);
  return (
    <div
      className={`run-statistics${cumulative ? " cumulative" : ""}${compact ? " compact" : ""}`}
    >
      <div className="statistics-items">
        {cumulative && <span>{t("stats.conversation")}</span>}
        <span
          className="stat-hint"
          tabIndex={0}
          aria-label={t("stats.durationTooltip")}
          data-tooltip={t("stats.durationTooltip")}
        >
          <Timer size={12} />
          {durationMs >= 60000
            ? `${Math.floor(durationMs / 60000)}m ${Math.floor(durationMs / 1000) % 60}s`
            : `${(durationMs / 1000).toFixed(1)}s`}
        </span>
        <span
          className="stat-hint"
          tabIndex={0}
          aria-label={t("stats.totalTooltip")}
          data-tooltip={t("stats.totalTooltip")}
        >
          <Sigma size={12} />
          {prefix}
          {formatTokens(usage.inputTokens + usage.outputTokens)}
        </span>
        <span
          className="stat-hint"
          tabIndex={0}
          aria-label={t("stats.speedTooltip")}
          data-tooltip={t("stats.speedTooltip")}
        >
          <Gauge size={12} />
          {prefix}
          {speed.toFixed(1)} tok/s
        </span>
        {!!usage.cacheWriteTokens && (
          <span
            className="stat-hint"
            tabIndex={0}
            aria-label={t("stats.cacheWrite")}
            data-tooltip={t("stats.cacheWrite")}
          >
            <Database size={12} />
            {prefix}
            {formatTokens(usage.cacheWriteTokens)}
          </span>
        )}
        {!!usage.cacheReadTokens && (
          <span
            className="stat-hint"
            tabIndex={0}
            aria-label={t("stats.cacheRead")}
            data-tooltip={t("stats.cacheRead")}
          >
            <Repeat size={12} />
            {prefix}
            {formatTokens(usage.cacheReadTokens)}
          </span>
        )}
        <span
          className="stat-hint"
          tabIndex={0}
          aria-label={t("stats.modelTooltip")}
          data-tooltip={t("stats.modelTooltip")}
        >
          <ModelBrandIcon model={metrics.model} size={13} />
          {metrics.model}
        </span>
      </div>
    </div>
  );
}
