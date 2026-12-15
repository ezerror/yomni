import { Database, Gauge, Repeat, Sigma, Timer } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import type { RunMetrics } from "@yomni/contracts";
import { Tooltip } from "@yomni/ui/tooltip";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";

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
        <Tooltip content={t("stats.durationTooltip")}>
          <span
            className="stat-hint"
            tabIndex={0}
            aria-label={t("stats.durationTooltip")}
          >
            <Timer size={12} />
            {durationMs >= 60000
              ? `${Math.floor(durationMs / 60000)}m ${Math.floor(durationMs / 1000) % 60}s`
              : `${(durationMs / 1000).toFixed(1)}s`}
          </span>
        </Tooltip>
        <Tooltip content={t("stats.totalTooltip")}>
          <span
            className="stat-hint"
            tabIndex={0}
            aria-label={t("stats.totalTooltip")}
          >
            <Sigma size={12} />
            {prefix}
            {formatTokens(usage.inputTokens + usage.outputTokens)}
          </span>
        </Tooltip>
        <Tooltip content={t("stats.speedTooltip")}>
          <span
            className="stat-hint"
            tabIndex={0}
            aria-label={t("stats.speedTooltip")}
          >
            <Gauge size={12} />
            {prefix}
            {speed.toFixed(1)} tok/s
          </span>
        </Tooltip>
        {!!usage.cacheWriteTokens && (
          <Tooltip content={t("stats.cacheWrite")}>
            <span
              className="stat-hint"
              tabIndex={0}
              aria-label={t("stats.cacheWrite")}
            >
              <Database size={12} />
              {prefix}
              {formatTokens(usage.cacheWriteTokens)}
            </span>
          </Tooltip>
        )}
        {!!usage.cacheReadTokens && (
          <Tooltip content={t("stats.cacheRead")}>
            <span
              className="stat-hint"
              tabIndex={0}
              aria-label={t("stats.cacheRead")}
            >
              <Repeat size={12} />
              {prefix}
              {formatTokens(usage.cacheReadTokens)}
            </span>
          </Tooltip>
        )}
        <Tooltip content={t("stats.modelTooltip") + " · " + metrics.model}>
          <span
            className="stat-hint run-model"
            tabIndex={0}
            aria-label={t("stats.modelTooltip")}
          >
            <ModelBrandIcon model={metrics.model} size={13} />
            <span>{metrics.model}</span>
          </span>
        </Tooltip>
      </div>
    </div>
  );
}
