import { useEffect, useRef, useState } from "react";
import { ProcessElapsedClock } from "./process-elapsed-clock";

export function useProcessElapsed({
  durationMs,
  running,
  zh,
}: {
  durationMs: number | undefined;
  running: boolean;
  zh: boolean;
}) {
  const clock = useRef<ProcessElapsedClock | null>(null);
  if (!clock.current) clock.current = new ProcessElapsedClock();
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const elapsed = clock.current.read(durationMs ?? 0, running, performance.now());
  if (!running && durationMs === undefined) return undefined;
  if (!running && elapsed < 1000) return zh ? "用时不到 1 秒" : "Worked for less than 1s";
  const seconds = Math.floor(elapsed / 1000);
  return zh
    ? seconds < 60
      ? `用时 ${seconds}秒`
      : `用时 ${Math.floor(seconds / 60)}分钟${seconds % 60}秒`
    : seconds < 60
      ? `Worked for ${seconds}s`
      : `Worked for ${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
