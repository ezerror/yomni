import { useEffect, useState } from "react";

export function GoalElapsed({
  startedAt,
  completedAt,
  language,
}: {
  startedAt?: string;
  completedAt?: string;
  language: string;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!startedAt || completedAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt, completedAt]);
  if (!startedAt) return null;
  const seconds = Math.max(
    0,
    Math.floor(
      ((completedAt ? Date.parse(completedAt) : now) - Date.parse(startedAt)) /
        1000,
    ),
  );
  if (!Number.isFinite(seconds)) return null;
  const duration =
    seconds < 60
      ? `${seconds}s`
      : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return (
    <time dateTime={startedAt} title={new Date(startedAt).toLocaleString()}>
      {language.startsWith("zh") ? `已用时 ${duration}` : `Elapsed ${duration}`}
    </time>
  );
}
