import { useState } from "react";
import "./tasks.css";
export interface ProgressProps {
  completed: number;
  total?: number;
  unit?: string;
  message?: string;
}
export function Progress({ completed, total, unit, message }: ProgressProps) {
  const known =
    total !== undefined && Number.isFinite(total) && total >= completed;
  return (
    <div className="pal-progress">
      <progress
        aria-label={message || "任务进度"}
        {...(known ? { value: completed, max: Math.max(1, total) } : {})}
      />
      <small>
        {message || `${completed}${unit ?? ""}`}
        {known ? ` · ${completed}/${total}${unit ?? ""}` : ""}
      </small>
    </div>
  );
}
export interface TaskCardData {
  resultAvailable?: boolean;
  cancellable?: boolean;
  id: string;
  owner: string;
  title: string;
  status: string;
  binding: { projectId?: string | undefined; sessionId?: string | undefined };
  startedAt?: number;
  endedAt?: number;
  progress?: ProgressProps;
  error?: { message: string };
}
const labels: Record<string, string> = {
  queued: "等待执行",
  running: "运行中",
  cancelling: "正在停止",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "已取消",
};
export function TaskCard({
  task,
  onCancel,
  onDismiss,
  onResult,
}: {
  task: TaskCardData;
  onCancel?: () => void;
  onDismiss?: () => void;
  onResult?: () => Promise<unknown>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState<string>();
  const [loading, setLoading] = useState(false);
  const load = async () => {
    if (!onResult) return;
    setLoading(true);
    try {
      const text = JSON.stringify(await onResult(), null, 2);
      setResult(
        text.length > 20000
          ? text.slice(0, 20000) + "\n结果较长，仅显示前20,000字符"
          : text,
      );
    } catch {
      setResult("无法取得任务结果");
    } finally {
      setLoading(false);
    }
  };
  return (
    <article className="pal-task-card">
      <header>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {task.title}
        </button>
        <span>{labels[task.status] ?? task.status}</span>
      </header>
      <small>
        {task.owner}
        {task.binding.projectId ? ` · 项目 ${task.binding.projectId}` : ""}
        {task.binding.sessionId ? ` · 会话 ${task.binding.sessionId}` : ""}
      </small>
      {task.progress && <Progress {...task.progress} />}
      {expanded && (
        <div>
          <small>
            {task.id}
            {task.startedAt
              ? ` · ${new Date(task.startedAt).toLocaleTimeString()}`
              : ""}
            {task.endedAt && task.startedAt
              ? ` · ${Math.max(0, task.endedAt - task.startedAt) / 1000}s`
              : ""}
          </small>
          {task.error && <p role="alert">{task.error.message}</p>}
          {task.resultAvailable && onResult && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void load()}
            >
              {loading ? "正在读取" : "查看结果"}
            </button>
          )}
          {result !== undefined && (
            <pre className="pal-task-result">{result}</pre>
          )}
        </div>
      )}
      {["queued", "running", "cancelling"].includes(task.status) ? (
        <button
          type="button"
          disabled={task.status === "cancelling" || task.cancellable === false}
          onClick={onCancel}
        >
          {task.status === "cancelling" ? "正在停止" : "取消"}
        </button>
      ) : (
        onDismiss && (
          <button type="button" onClick={onDismiss}>
            移除记录
          </button>
        )
      )}
    </article>
  );
}
export function TaskList({
  tasks,
  onCancel,
  onDismiss,
  onResult,
}: {
  tasks: readonly TaskCardData[];
  onCancel: (id: string) => void;
  onDismiss?: (id: string) => void;
  onResult?: (id: string) => Promise<unknown>;
}) {
  const [page, setPage] = useState(0);
  const count = Math.max(1, Math.ceil(tasks.length / 20));
  const selected = Math.min(page, count - 1);
  return (
    <div className="pal-task-list">
      {tasks.slice(selected * 20, selected * 20 + 20).map((task) => (
        <TaskCard
          key={task.id}
          task={task}
          onCancel={() => onCancel(task.id)}
          {...(onResult ? { onResult: () => onResult(task.id) } : {})}
          {...(onDismiss ? { onDismiss: () => onDismiss(task.id) } : {})}
        />
      ))}
      {count > 1 && (
        <nav aria-label="任务分页">
          <button disabled={!selected} onClick={() => setPage(selected - 1)}>
            上一页
          </button>
          <span>
            {selected + 1}/{count}
          </span>
          <button
            disabled={selected + 1 >= count}
            onClick={() => setPage(selected + 1)}
          >
            下一页
          </button>
        </nav>
      )}
    </div>
  );
}
