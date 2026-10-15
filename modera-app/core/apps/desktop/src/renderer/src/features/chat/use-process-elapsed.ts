import { useEffect, useRef, useState } from "react";
import { ProcessElapsedClock } from "./process-elapsed-clock";

export function useProcessElapsed({
  durationMs,
  running,
  zh,
}: {
  durationMs: number;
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
  const seconds = Math.floor(
    clock.current.read(durationMs, running, performance.now()) / 1000,
  );
  return zh
    ? seconds < 60
      ? `用时 ${seconds}秒`
      : `用时 ${Math.floor(seconds / 60)}分钟${seconds % 60}秒`
    : seconds < 60
      ? `Worked for ${seconds}s`
      : `Worked for ${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
