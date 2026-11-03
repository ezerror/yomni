import { applicationServices, observePublicTasks } from "@anypal/plugin-sdk/application-clients";
import { usePublicTasks } from "@anypal/ui-runtime";
import { useState } from "react";
import { Terminal, Radio, AlertCircle, X } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import type { TaskSnapshot } from "@anypal/contracts";
import "./background-tasks.css";
export function useBackgroundTasks() {
  const snapshots = usePublicTasks();
  const tasks = snapshots.filter((task) =>
    ["queued", "running", "cancelling"].includes(task.status),
  );
  const failures = snapshots.filter((task) => task.status === "failed");
  return {
    tasks,
    failures,
    dismiss: (id: string) =>
      applicationServices().presentation.dismissTask({ id }),
  };
}
export function BackgroundTasks({
  tasks,
  failures,
  onDismiss,
}: {
  tasks: readonly TaskSnapshot[];
  failures: readonly TaskSnapshot[];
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
      <summary
        aria-label={
          zh
            ? `${tasks.length} 个运行中、${failures.length} 个失败的后台任务`
            : `${tasks.length} running, ${failures.length} failed background tasks`
        }
      >
        {failures.length ? <AlertCircle size={13} /> : <Radio size={13} />}
        <span>{tasks.length + failures.length}</span>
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
              <span>{task.title}</span>
              <small>
                {task.status === "cancelling"
                  ? zh
                    ? "正在停止"
                    : "Stopping"
                  : zh
                    ? "运行中"
                    : "Running"}{" "}
                ·{" "}
                {new Date(task.startedAt ?? 0).toLocaleTimeString(
                  i18n.language,
                  {
                    hour: "2-digit",
                    minute: "2-digit",
                  },
                )}
              </small>
            </div>
          </div>
        ))}
        {failures.map((failure) => (
          <div key={failure.id} className="background-failure">
            <AlertCircle size={13} />
            <div>
              <span>{failure.title}</span>
              <small>
                {zh
                  ? "执行失败；详情见宿主日志"
                  : "Failed; details are in the host log"}
              </small>
            </div>
            <button
              type="button"
              aria-label={zh ? "清除失败提示" : "Dismiss failure"}
              onClick={() => void onDismiss(failure.id)}
            >
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
    </details>
  );
}
