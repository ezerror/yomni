import { useLibraryText } from "./library-text.js";
("use client");
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  Check,
  AlertCircle as CircleAlert,
  Clock3,
  FileMinus2,
  LoaderCircle,
  Minus,
  RefreshCw,
  X,
} from "./icons.js";
import { Button } from "./primitives.js";
import { Tooltip } from "./tooltip.js";
import { PopoverMorph } from "./popover-morph.js";

export type IndexingState =
  | "disabled"
  | "pending"
  | "indexing"
  | "ready"
  | "failed"
  | "empty"
  | "unavailable";
const labels: Record<IndexingState, string> = {
  disabled: "Disabled",
  pending: "Queued",
  indexing: "Indexing",
  ready: "Ready",
  failed: "Index failed",
  empty: "No indexable text",
  unavailable: "Model unavailable",
};
const icons = {
  disabled: Minus,
  pending: Clock3,
  indexing: LoaderCircle,
  ready: Check,
  failed: CircleAlert,
  empty: FileMinus2,
  unavailable: CircleAlert,
};

export interface IndexingStatusProps {
  status: IndexingState;
  chunkCount?: number;
  completedChunks?: number;
  totalChunks?: number;
  stage?: "embedding" | "persisting" | undefined;
  error?: string | undefined;
}

/** Data is supplied by the caller. The badge never simulates indexing progress. */
export function IndexingStatusBadge({
  status,
  chunkCount,
  completedChunks,
  totalChunks,
  stage,
  error,
}: IndexingStatusProps) {
  const t = useLibraryText();
  const Icon = icons[status];
  const count =
    status === "ready" && chunkCount !== undefined
      ? `${chunkCount} ${t(chunkCount === 1 ? "indexed chunk" : "indexed chunks")}`
      : status === "indexing" && totalChunks
        ? `${completedChunks ?? 0}/${totalChunks} ${t("chunks")}`
        : "";
  const detail =
    error ||
    (stage === "persisting"
      ? t("Vectors generated. Saving index")
      : count
        ? `${t(labels[status])} · ${count}`
        : t(labels[status]));
  return (
    <span className="yomni-index-status" data-state={status}>
      <Tooltip content={detail}>
        <span className="yomni-index-badge" aria-label={detail}>
          <Icon
            size={12}
            className={status === "indexing" ? "yomni-index-spin" : undefined}
            aria-hidden="true"
          />
          {t(labels[status])}
        </span>
      </Tooltip>
      {count && <span className="yomni-index-count">{count}</span>}
    </span>
  );
}

export function IndexingProgress({
  completed,
  total,
  label,
}: {
  completed: number;
  total: number;
  label?: string;
}) {
  const t = useLibraryText();
  const value = total > 0 ? Math.max(0, Math.min(completed, total)) : 0;
  return (
    <div
      className="yomni-index-progress"
      role="progressbar"
      aria-label={label ?? t("Embedding progress")}
      aria-valuemin={0}
      aria-valuemax={Math.max(total, 1)}
      aria-valuenow={value}
      aria-valuetext={`${value}/${total} ${t("chunks")}`}
    >
      <span style={{ transform: `scaleX(${total > 0 ? value / total : 0})` }} />
    </div>
  );
}

export interface IndexingSummaryProps {
  status: IndexingState;
  modelLabel: string;
  error?: string | undefined;
  total: number;
  counts: Partial<Record<IndexingState, number>>;
  completedChunks: number;
  totalChunks: number;
  current?:
    | {
        name: string;
        completedChunks: number;
        totalChunks: number;
        stage?: "embedding" | "persisting" | undefined;
      }
    | undefined;
  failures?: readonly { id: string; name: string; error: string }[];
  disabled?: boolean;
  onRetry?(id: string): void;
  onRetryFailed?(): void;
  onSettings?(): void;
}

/** Compact, controlled-data summary reusable by host-rendered plugin workbenches. */
export function IndexingSummary({
  status,
  modelLabel,
  error,
  total,
  counts,
  completedChunks,
  totalChunks,
  current,
  failures = [],
  disabled,
  onRetry,
  onRetryFailed,
  onSettings,
}: IndexingSummaryProps) {
  const t = useLibraryText();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const attach = useCallback((element: HTMLDivElement | null) => {
    if (element)
      requestAnimationFrame(() => {
        if (element.isConnected) element.focus({ preventScroll: true });
      });
  }, []);
  const Icon = icons[status];
  const ready = counts.ready ?? 0;
  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!open) return;
    // A completed retry removes its button, so Escape must also work from the body.
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open, close]);
  return (
    <>
      <Tooltip content={t("View library indexing status")}>
        <Button
          ref={trigger}
          variant="quiet"
          size="small"
          className="yomni-index-summary-trigger"
          data-state={status}
          aria-label={t("Vector index status")}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          <Icon
            size={14}
            className={status === "indexing" ? "yomni-index-spin" : undefined}
            aria-hidden="true"
          />
          <span>
            {status === "ready" ? t("Index ready") : t(labels[status])}
          </span>
          {!["disabled", "unavailable", "empty"].includes(status) && (
            <span className="yomni-index-trigger-count">
              {ready}/{total}
            </span>
          )}
        </Button>
      </Tooltip>
      <PopoverMorph
        open={open}
        onOpenChange={setOpen}
        anchor={trigger.current}
        className="yomni-index-popover"
      >
        <div
          ref={attach}
          id={id}
          className="yomni-index-summary"
          role="dialog"
          aria-label={t("Library indexing status")}
          tabIndex={-1}
        >
          <header>
            <strong>{t("Vector index")}</strong>
            <Tooltip content={t("Close")}>
              <Button
                variant="quiet"
                size="icon"
                aria-label={t("Close indexing status")}
                onClick={close}
              >
                <X size={14} />
              </Button>
            </Tooltip>
          </header>
          <div className="yomni-index-model">
            <span>{t("Model")}</span>
            <strong>{modelLabel}</strong>
          </div>
          <div className="yomni-index-overview">
            <span>
              <strong>{ready}</strong> / {total} {t("ready")}
            </span>
            <IndexingStatusBadge status={status} />
          </div>
          {totalChunks > 0 && status !== "disabled" && (
            <>
              <IndexingProgress
                completed={completedChunks}
                total={totalChunks}
              />
              <div className="yomni-index-progress-label">
                <span>{t("Embedding")}</span>
                <span>
                  {completedChunks} / {totalChunks} {t("chunks")}
                </span>
              </div>
            </>
          )}
          <div
            className="yomni-index-totals"
            aria-label={t("Document status counts")}
          >
            {(
              [
                "ready",
                "indexing",
                "pending",
                "failed",
                "empty",
                ...((counts.disabled ?? 0) > 0 ? ["disabled" as const] : []),
              ] as const
            ).map((state) => (
              <div
                key={state}
                data-state={state}
                data-nonzero={(counts[state] ?? 0) > 0}
              >
                <span>{t(labels[state])}</span>
                <strong>{counts[state] ?? 0}</strong>
              </div>
            ))}
          </div>
          {current && (
            <section
              className="yomni-index-current"
              aria-label={t("Document being indexed")}
            >
              <span>{t("Current document")}</span>
              <strong>{current.name}</strong>
              <small>
                {current.stage === "persisting"
                  ? t("Saving index")
                  : `${current.completedChunks} / ${current.totalChunks} ${t("chunks")}`}
              </small>
            </section>
          )}
          {failures.length > 0 && (
            <section
              className="yomni-index-failures"
              aria-label={t("Failed documents")}
            >
              {failures.map((item) => (
                <div key={item.id}>
                  <div>
                    <strong>{item.name}</strong>
                    <span>{item.error}</span>
                  </div>
                  {onRetry && (
                    <Tooltip content={`${t("Retry")} ${item.name}`}>
                      <Button
                        variant="quiet"
                        size="icon"
                        aria-label={`${t("Retry")} ${item.name}`}
                        disabled={disabled || status === "unavailable"}
                        onClick={() => onRetry(item.id)}
                      >
                        <RefreshCw size={13} />
                      </Button>
                    </Tooltip>
                  )}
                </div>
              ))}
            </section>
          )}
          {status === "failed" && !failures.length && error && (
            <p className="yomni-index-error" role="status">
              {error}
            </p>
          )}
          <footer>
            {onSettings && (
              <Button
                variant="quiet"
                size="small"
                onClick={() => {
                  setOpen(false);
                  onSettings();
                }}
              >
                {t("Retrieval settings")}
              </Button>
            )}
            {(!!failures.length || status === "failed") && onRetryFailed && (
              <Button
                variant="quiet"
                size="small"
                disabled={disabled || status === "unavailable"}
                onClick={onRetryFailed}
              >
                {failures.length ? t("Retry failed") : t("Retry indexing")}
              </Button>
            )}
          </footer>
        </div>
      </PopoverMorph>
    </>
  );
}
