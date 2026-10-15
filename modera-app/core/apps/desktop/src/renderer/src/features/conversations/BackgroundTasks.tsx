import { usePublicTasks } from "../public-capabilities/task-store";
import { useState } from "react";
import { Terminal, Radio, AlertCircle, X } from "@modera/ui/icons";
import { useTranslation } from "react-i18next";
import type { BackgroundTask, BackgroundTaskFailure } from "@modera/contracts";
import "./background-tasks.css";
export function useBackgroundTasks() {
  const snapshots = usePublicTasks();
  const tasks: BackgroundTask[] = snapshots
    .filter((t) => ["queued", "running", "cancelling"].includes(t.status))
    .map((t) => ({
      id: t.id,
      owner: t.owner,
      sessionId: t.binding.sessionId ?? "",
      ...(t.binding.projectId ? { projectId: t.binding.projectId } : {}),
      label: t.title,
      startedAt: t.startedAt ?? 0,
      stopping: t.status === "cancelling",
    }));
  const failures: BackgroundTaskFailure[] = snapshots
    .filter((t) => t.status === "failed")
    .map((t) => ({
      id: t.id,
      owner: t.owner,
      sessionId: t.binding.sessionId ?? "",
      ...(t.binding.projectId ? { projectId: t.binding.projectId } : {}),
      label: t.title,
      failedAt: t.endedAt ?? 0,
    }));
  return {
    tasks,
    failures,
    dismiss: (id: string) => window.modera.publicHost.dismissTask(id),
  };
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
              <span>{task.label}</span>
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
              <span>{failure.label}</span>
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
