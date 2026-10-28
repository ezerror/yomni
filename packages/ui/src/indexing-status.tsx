"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  Check,
  CircleAlert,
  Clock3,
  FileMinus2,
  LoaderCircle,
  Minus,
  RefreshCw,
  X,
} from "lucide-react";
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
  disabled: "未启用",
  pending: "等待索引",
  indexing: "索引中",
  ready: "就绪",
  failed: "索引失败",
  empty: "无可索引内容",
  unavailable: "模型不可用",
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
  const Icon = icons[status];
  const count =
    status === "ready" && chunkCount !== undefined
      ? `${chunkCount} 个分块`
      : status === "indexing" && totalChunks
        ? `${completedChunks ?? 0}/${totalChunks} 分块`
        : "";
  const detail =
    error ||
    (stage === "persisting"
      ? "向量已生成，正在保存索引"
      : count
        ? `${labels[status]} · ${count}`
        : labels[status]);
  return (
    <span className="mu-index-status" data-state={status}>
      <Tooltip content={detail}>
        <span className="mu-index-badge" aria-label={detail}>
          <Icon
            size={12}
            className={status === "indexing" ? "mu-index-spin" : undefined}
            aria-hidden="true"
          />
          {labels[status]}
        </span>
      </Tooltip>
      {count && <span className="mu-index-count">{count}</span>}
    </span>
  );
}

export function IndexingProgress({
  completed,
  total,
  label = "向量生成进度",
}: {
  completed: number;
  total: number;
  label?: string;
}) {
  const value = total > 0 ? Math.max(0, Math.min(completed, total)) : 0;
  return (
    <div
      className="mu-index-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.max(total, 1)}
      aria-valuenow={value}
      aria-valuetext={`${value}/${total} 分块`}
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
      <Tooltip content="查看全库向量索引状态">
        <Button
          ref={trigger}
          variant="quiet"
          size="small"
          className="mu-index-summary-trigger"
          data-state={status}
          aria-label="向量索引状态"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          <Icon
            size={14}
            className={status === "indexing" ? "mu-index-spin" : undefined}
            aria-hidden="true"
          />
          <span>{status === "ready" ? "索引就绪" : labels[status]}</span>
          {!["disabled", "unavailable", "empty"].includes(status) && (
            <span className="mu-index-trigger-count">
              {ready}/{total}
            </span>
          )}
        </Button>
      </Tooltip>
      <PopoverMorph
        open={open}
        onOpenChange={setOpen}
        anchor={trigger.current}
        className="mu-index-popover"
      >
        <div
          ref={attach}
          id={id}
          className="mu-index-summary"
          role="dialog"
          aria-label="全库索引状态"
          tabIndex={-1}
        >
          <header>
            <strong>向量索引</strong>
            <Tooltip content="关闭">
              <Button
                variant="quiet"
                size="icon"
                aria-label="关闭索引状态"
                onClick={close}
              >
                <X size={14} />
              </Button>
            </Tooltip>
          </header>
          <div className="mu-index-model">
            <span>模型</span>
            <strong>{modelLabel}</strong>
          </div>
          <div className="mu-index-overview">
            <span>
              <strong>{ready}</strong> / {total} 篇就绪
            </span>
            <IndexingStatusBadge status={status} />
          </div>
          {totalChunks > 0 && status !== "disabled" && (
            <>
              <IndexingProgress
                completed={completedChunks}
                total={totalChunks}
              />
              <div className="mu-index-progress-label">
                <span>向量生成</span>
                <span>
                  {completedChunks} / {totalChunks} 分块
                </span>
              </div>
            </>
          )}
          <div className="mu-index-totals" aria-label="文档状态统计">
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
                <span>{labels[state]}</span>
                <strong>{counts[state] ?? 0}</strong>
              </div>
            ))}
          </div>
          {current && (
            <section className="mu-index-current" aria-label="正在索引的文档">
              <span>当前文档</span>
              <strong>{current.name}</strong>
              <small>
                {current.stage === "persisting"
                  ? "正在保存索引"
                  : `${current.completedChunks} / ${current.totalChunks} 分块`}
              </small>
            </section>
          )}
          {failures.length > 0 && (
            <section className="mu-index-failures" aria-label="索引失败的文档">
              {failures.map((item) => (
                <div key={item.id}>
                  <div>
                    <strong>{item.name}</strong>
                    <span>{item.error}</span>
                  </div>
                  {onRetry && (
                    <Tooltip content={`重试 ${item.name}`}>
                      <Button
                        variant="quiet"
                        size="icon"
                        aria-label={`重试 ${item.name}`}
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
            <p className="mu-index-error" role="status">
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
                检索设置
              </Button>
            )}
            {(!!failures.length || status === "failed") && onRetryFailed && (
              <Button
                variant="quiet"
                size="small"
                disabled={disabled || status === "unavailable"}
                onClick={onRetryFailed}
              >
                {failures.length ? "重试失败项" : "重试索引"}
              </Button>
            )}
          </footer>
        </div>
      </PopoverMorph>
    </>
  );
}
