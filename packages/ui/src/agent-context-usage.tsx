"use client";
import { useEffect, useRef, useState } from "react";
import { Popover } from "radix-ui";
import { LoaderCircle } from "./icons.js";
import { cx, useUi, useUiReducedMotion } from "./provider.js";
import { AgentContextWindow } from "./agent-context-window.js";
import { contextUsageSummary } from "./context-usage-data.js";
import { contextUsageComposition } from "./context-usage-composition.js";
import { focusPopoverSurface } from "./popover-focus.js";
export { AgentContextWindow } from "./agent-context-window.js";
export { contextUsageSummary } from "./context-usage-data.js";
export { contextUsageComposition } from "./context-usage-composition.js";

/** Last request counts. Cache is already included in provider inputTokens. */
export interface AgentContextMetrics {
  breakdown?: import("@yomni/contracts").ContextBreakdown;
  inputTokens: number;
  inputBudget: number;
  outputTokens?: number;
  usage?: {
    inputTokens: number;
    outputTokens?: number;
    cacheReadTokens?: number;
  };
}
export interface AgentContextUsageProps {
  context: AgentContextMetrics;
  compacting?: boolean | undefined;
  model?: string | undefined;
  locale?: "zh" | "en";
  className?: string;
  collisionBoundary?: Element | null | undefined;
}
const compact = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(Math.round(value));

export function AgentContextUsage({
  context,
  compacting = false,
  model,
  locale = "zh",
  className,
  collisionBoundary,
}: AgentContextUsageProps) {
  const data = contextUsageSummary(context);
  const percent =
    contextUsageComposition(context, locale)?.percent ?? data.percent;
  const { portal } = useUi();
  const reduced = useUiReducedMotion();
  const zh = locale !== "en";
  const [open, setOpen] = useState(false);
  const [present, setPresent] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open || !present) return;
    if (reduced) {
      setPresent(false);
      return;
    }
    // A close before the first painted entrance has no transitionend event.
    const frame = requestAnimationFrame(() => {
      if (
        !content.current ||
        Number(getComputedStyle(content.current).opacity) === 0
      )
        setPresent(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [open, present, reduced]);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setPresent(true);
        setOpen(next);
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cx(
            "yomni-context-trigger",
            reduced && "is-reduced",
            compacting && "is-compacting",
            data.budget > 0 && data.percent >= 85 && "is-warning",
            className,
          )}
          aria-label={zh ? "上下文占用" : "Context usage"}
          aria-description={`${data.estimated ? "≈" : ""}${compact(data.total)} / ${compact(data.budget)} (${percent}%)`}
        >
          {compacting ? (
            <LoaderCircle
              size={17}
              className="yomni-context-spinner"
              aria-hidden="true"
            />
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle
                className="yomni-context-trigger-track"
                cx="12"
                cy="12"
                r="9"
              />
              <circle
                className="yomni-context-trigger-fill"
                cx="12"
                cy="12"
                r="9"
                pathLength="100"
                strokeDasharray={`${Math.min(100, percent)} 100`}
              />
            </svg>
          )}
          <span>{data.budget > 0 ? `${percent}%` : "—"}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal container={portal} forceMount={present || undefined}>
        <Popover.Content
          ref={content}
          onOpenAutoFocus={focusPopoverSurface}
          inert={!open}
          aria-hidden={!open}
          onTransitionEnd={(event) => {
            if (
              event.target === event.currentTarget &&
              event.propertyName === "opacity" &&
              !open
            )
              setPresent(false);
          }}
          side="top"
          align="end"
          sideOffset={12}
          collisionPadding={12}
          collisionBoundary={collisionBoundary ?? undefined}
          className={cx("yomni-context-popover", reduced && "is-reduced")}
          aria-label={zh ? "上下文窗口" : "Context window"}
        >
          <AgentContextWindow
            context={context}
            compacting={compacting}
            model={model}
            locale={locale}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
