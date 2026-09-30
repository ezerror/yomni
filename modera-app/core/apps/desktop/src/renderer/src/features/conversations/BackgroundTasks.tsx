import { Tooltip } from "@modera/ui";
import { useEffect, useState } from "react";
import { Terminal, Radio, AlertCircle, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BackgroundTask, BackgroundTaskFailure } from "@modera/contracts";
import "./background-tasks.css";
export function useBackgroundTasks() {
  const [tasks, setTasks] = useState<readonly BackgroundTask[]>([]);
  const [failures, setFailures] = useState<readonly BackgroundTaskFailure[]>([]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    const refresh = () => {
      timer = undefined;
      const current = ++generation;
      void Promise.all([
        window.modera.plugins.backgroundTasks(),
        window.modera.plugins.backgroundFailures(),
      ])
        .then(([value, failed]) => {
          if (alive && current === generation) {
            setTasks((previous) =>
              JSON.stringify(previous) === JSON.stringify(value)
                ? previous
                : value,
            );
            setFailures((previous) =>
              JSON.stringify(previous) === JSON.stringify(failed)
                ? previous
                : failed,
            );
          }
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
  const dismiss = async (id: string) => {
    try {
      await window.modera.plugins.dismissBackgroundFailure(id);
      setFailures((previous) => previous.filter((failure) => failure.id !== id));
    } catch (error) {
      console.warn("[Background task failure dismissal]", error);
    }
  };
  return { tasks, failures, dismiss };
}
export function BackgroundTasks({
  tasks,
  failures,
  onDismiss,
}: {
  tasks: readonly BackgroundTask[];
  failures: readonly BackgroundTaskFailure[];
  onDismiss: (id: string) => Promise<void>;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [top, setTop] = useState(80);
  if (!tasks.length && !failures.length) return null;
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
      className={`conversation-background${failures.length ? " has-failures" : ""}`}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget))
          e.currentTarget.open = false;
      }}
    >
      <Tooltip content={failures.length ? (zh ? "后台任务执行失败" : "Background task failed") : (zh ? "后台任务仍在运行" : "Background tasks running")}><summary

        aria-label={
          zh ? `${tasks.length} 个运行中、${failures.length} 个失败的后台任务` : `${tasks.length} running, ${failures.length} failed background tasks`
        }
      >
        {failures.length ? <AlertCircle size={13} /> : <Radio size={13} />}
        <span>{tasks.length + failures.length}</span>
      </summary></Tooltip>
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
              <Tooltip content={task.label}><span >{task.label}</span></Tooltip>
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
        {failures.map((failure) => (
          <div key={failure.id} className="background-failure">
            <AlertCircle size={13} />
            <div>
              <Tooltip content={failure.label}><span >{failure.label}</span></Tooltip>
              <small>{zh ? "执行失败；详情见宿主日志" : "Failed; details are in the host log"}</small>
            </div>
            <button type="button" aria-label={zh ? "清除失败提示" : "Dismiss failure"} onClick={() => void onDismiss(failure.id)}>
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
    </details>
  );
}
