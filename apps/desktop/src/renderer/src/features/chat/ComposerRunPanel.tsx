import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { RunMetrics } from "@anypal/contracts";
import { RunStatistics } from "./RunStatistics";

export type RunPanelActivity = "waiting" | "generating" | "tool";

export function ComposerRunPanel({
  enabled = true,
  ...props
}: React.ComponentProps<typeof ActiveComposerRunPanel> & {
  readonly enabled?: boolean;
}) {
  return enabled ? (
    <ActiveComposerRunPanel {...props} />
  ) : (
    <div className="composer-stack">{props.children}</div>
  );
}

function ActiveComposerRunPanel({
  children,
  running,
  runKey,
  metrics,
  startedAt,
  activity,
  outcome,
}: {
  readonly children: ReactNode;
  readonly running: boolean;
  readonly runKey?: string | undefined;
  readonly startedAt?: number | undefined;
  readonly metrics?: RunMetrics | undefined;
  readonly activity: RunPanelActivity;
  readonly outcome?: "completed" | "cancelled" | "failed" | undefined;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const [phase, setPhase] = useState<"open" | "closing" | "hidden">(
    running ? "open" : "hidden",
  );
  const [retained, setRetained] = useState<RunMetrics>();
  const latest = useRef<RunMetrics>(undefined);
  const previousRun = useRef(runKey);
  const hasRun = useRef(running);
  const [finalOutcome, setFinalOutcome] = useState(outcome);

  useEffect(() => {
    if (running && previousRun.current !== runKey) {
      previousRun.current = runKey;
      latest.current = undefined;
      setRetained(undefined);
    }
    if (metrics) {
      latest.current = metrics;
      setRetained(metrics);
    }
  }, [metrics, running, runKey]);

  useEffect(() => {
    if (running) {
      hasRun.current = true;
      setPhase("open");
      setFinalOutcome(undefined);
      return;
    }
    if (!hasRun.current || !latest.current) {
      setPhase("hidden");
      return;
    }
    setRetained(latest.current);
    const close = window.setTimeout(() => setPhase("closing"), 3000);
    const hide = window.setTimeout(() => setPhase("hidden"), 3480);
    return () => {
      window.clearTimeout(close);
      window.clearTimeout(hide);
    };
  }, [running, runKey]);

  useEffect(() => {
    if (!running && outcome) setFinalOutcome(outcome);
  }, [running, outcome]);

  const visible = running || phase !== "hidden";
  const expanded = running || phase === "open";
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [running, runKey]);
  const displayed =
    running && metrics
      ? {
          ...metrics,
          durationMs: startedAt
            ? Math.max(metrics.durationMs, clock - startedAt)
            : metrics.durationMs,
        }
      : retained;

  const status = running ? activity : (finalOutcome ?? "completed");
  const targetSpeed =
    displayed && displayed.durationMs > 0
      ? displayed.usage.outputTokens / (displayed.durationMs / 1000)
      : 0;
  const speed = useSmoothedSpeed(targetSpeed, running, runKey);
  const label = t(`stats.status.${status}`);

  return (
    <div
      className={`composer-stack${expanded ? " composer-stack-running" : ""}`}
    >
      {children}
      {visible && (
        <div
          className={`composer-run-panel${expanded ? "" : " composer-run-panel-closing"}`}
          data-status={status}
        >
          <span
            className="composer-run-status"
            role="status"
            aria-label={label}
            title={label}
          >
            <span className="composer-run-status-dot" aria-hidden="true" />
          </span>
          {displayed && (
            <RunStatistics metrics={displayed} compact speedOverride={speed} />
          )}
        </div>
      )}
    </div>
  );
}

function useSmoothedSpeed(
  target: number,
  running: boolean,
  runKey?: string,
): number {
  const [value, setValue] = useState(target);
  const current = useRef(target);
  const previousRun = useRef(runKey);
  useEffect(() => {
    if (
      !running ||
      previousRun.current !== runKey ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      previousRun.current = runKey;
      current.current = target;
      setValue(target);
      return;
    }
    const start = performance.now();
    const from = current.current;
    let frame = 0;
    const update = (now: number) => {
      const progress = Math.min(1, (now - start) / 450);
      current.current = from + (target - from) * (1 - (1 - progress) ** 3);
      setValue(current.current);
      if (progress < 1) frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [target, running, runKey]);
  return running ? value : target;
}
