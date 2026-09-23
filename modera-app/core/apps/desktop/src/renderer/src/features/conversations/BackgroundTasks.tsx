import { useEffect, useState } from "react";
import { Terminal, Radio } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BackgroundTask } from "@modera/contracts";
import "./background-tasks.css";
export function useBackgroundTasks() {
  const [tasks, setTasks] = useState<readonly BackgroundTask[]>([]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    const refresh = () => {
      timer = undefined;
      const current = ++generation;
      void window.modera.plugins
        .backgroundTasks()
        .then((value) => {
          if (alive && current === generation)
            setTasks((previous) =>
              JSON.stringify(previous) === JSON.stringify(value)
                ? previous
                : value,
            );
        })
        .catch(() => {});
    };
    refresh();
    const off = window.modera.plugins.onUiChanged(() => {
      timer ??= setTimeout(refresh, 150);
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      off();
    };
  }, []);
  return tasks;
}
export function BackgroundTasks({
  tasks,
}: {
  tasks: readonly BackgroundTask[];
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [top, setTop] = useState(80);
  if (!tasks.length) return null;
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open)
          setTop(
            Math.max(
              10,
              Math.min(
                e.currentTarget.getBoundingClientRect().bottom + 6,
                window.innerHeight - 250,
              ),
            ),
          );
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.currentTarget.open = false;
      }}
      className="conversation-background"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget))
          e.currentTarget.open = false;
      }}
    >
      <summary
        title={zh ? "后台任务仍在运行" : "Background tasks running"}
        aria-label={
          zh ? `${tasks.length} 个后台任务` : `${tasks.length} background tasks`
        }
      >
        <Radio size={13} />
        <span>{tasks.length}</span>
      </summary>
      <div className="background-popover" style={{ top }}>
        <strong>{zh ? "后台任务" : "Background tasks"}</strong>
        <p>
          {zh
            ? "这些任务独立于本轮回复继续执行。"
            : "These tasks continue after the response finishes."}
        </p>
        {tasks.map((task) => (
          <div key={task.id}>
            <Terminal size={13} />
            <div>
              <span title={task.label}>{task.label}</span>
              <small>
                {task.stopping
                  ? zh
                    ? "正在停止"
                    : "Stopping"
                  : zh
                    ? "运行中"
                    : "Running"}{" "}
                ·{" "}
                {new Date(task.startedAt).toLocaleTimeString(i18n.language, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </small>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}
