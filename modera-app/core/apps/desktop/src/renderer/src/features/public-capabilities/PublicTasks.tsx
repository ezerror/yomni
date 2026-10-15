import type { ProjectSnapshot } from "@modera/contracts";
import { PROJECT_CHANGE_EVENT } from "../../app/project-events";
import { PROJECT_DIRECTORY_CHANGE_EVENT } from "../errors/operation-error-events";
import { useEffect, useState } from "react";
import { TaskList } from "@modera/ui";
import { usePublicTasks } from "./task-store";
import "./public-tasks.css";
export function PublicTasks() {
  const tasks = usePublicTasks();
  const [open, setOpen] = useState(false),
    [completed, setCompleted] = useState(false),
    [project, setProject] = useState("current"),
    [session, setSession] = useState(""),
    [status, setStatus] = useState(""),
    [owner, setOwner] = useState(""),
    [error, setError] = useState("");
  const [projects, setProjects] = useState<ProjectSnapshot>();
  useEffect(() => {
    let alive = true;
    const refresh = () =>
      void window.modera.projects
        .list()
        .then((value) => {
          if (alive) setProjects(value);
        })
        .catch(() => {});
    refresh();
    window.addEventListener(PROJECT_CHANGE_EVENT, refresh);
    window.addEventListener(PROJECT_DIRECTORY_CHANGE_EVENT, refresh);
    return () => {
      alive = false;
      window.removeEventListener(PROJECT_CHANGE_EVENT, refresh);
      window.removeEventListener(PROJECT_DIRECTORY_CHANGE_EVENT, refresh);
    };
  }, []);
  const projectId = project === "current" ? projects?.activeId : project;
  if (!tasks.length) return null;
  const active = tasks.filter((t) =>
    ["queued", "running", "cancelling"].includes(t.status),
  );
  const selected = tasks.filter(
    (t) =>
      (status
        ? t.status === status
        : completed ||
          ["queued", "running", "cancelling"].includes(t.status)) &&
      (!projectId || t.binding.projectId === projectId) &&
      (!session || t.binding.sessionId === session) &&
      (!owner || t.owner === owner),
  );
  const run = (promise: Promise<unknown>) =>
    void promise.catch(() => setError("任务操作失败，请重试"));
  return (
    <aside className="pal-public-tasks">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        后台任务 · {active.length}
      </button>
      {open && (
        <dialog
          open
          aria-modal="false"
          aria-label="后台任务"
          onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false);
          }}
        >
          <header>
            <strong>后台任务</strong>
            <button onClick={() => setOpen(false)} aria-label="关闭任务列表">
              ×
            </button>
          </header>
          <label>
            项目
            <select
              aria-label="项目"
              value={project}
              onChange={(e) => setProject(e.target.value)}
            >
              <option value="current">当前项目</option>
              <option value="">全部可见项目</option>
              {[
                ...new Set(
                  tasks.map((t) => t.binding.projectId).filter(Boolean),
                ),
              ].map((id) => (
                <option key={id} value={id}>
                  {projects?.items.find((p) => p.id === id)?.name ?? id}
                </option>
              ))}
            </select>
          </label>
          <label>
            会话
            <select
              aria-label="会话"
              value={session}
              onChange={(e) => setSession(e.target.value)}
            >
              <option value="">全部会话</option>
              {[
                ...new Set(
                  tasks
                    .filter(
                      (t) => !projectId || t.binding.projectId === projectId,
                    )
                    .map((t) => t.binding.sessionId)
                    .filter(Boolean),
                ),
              ].map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <label>
            状态
            <select
              aria-label="状态"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                if (e.target.value) setCompleted(true);
              }}
            >
              <option value="">全部状态</option>
              {[
                ["queued", "等待执行"],
                ["running", "运行中"],
                ["cancelling", "正在停止"],
                ["succeeded", "已完成"],
                ["failed", "失败"],
                ["cancelled", "已取消"],
              ].map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            来源
            <select
              aria-label="来源"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
            >
              <option value="">全部来源</option>
              {[...new Set(tasks.map((t) => t.owner))].map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={completed}
              onChange={(e) => setCompleted(e.target.checked)}
            />
            显示完成记录
          </label>
          {error && <p role="alert">{error}</p>}
          <TaskList
            tasks={selected}
            onResult={(id) => window.modera.publicHost.taskResult(id)}
            onCancel={(id) => run(window.modera.publicHost.cancelTask(id))}
            onDismiss={(id) => run(window.modera.publicHost.dismissTask(id))}
          />
          {!selected.length && <p>暂无符合条件的任务</p>}
        </dialog>
      )}
    </aside>
  );
}
