import { useEffect, useState } from "react";
import { TaskCenter } from "@anypal/ui";
import { usePublicTasks } from "./task-store";
import type { TaskSnapshot } from "@anypal/contracts";

export interface TaskCenterSource {
  readonly tasks: readonly TaskSnapshot[];
  readonly label: string;
  cancel(id: string): Promise<void>;
  dismiss(id: string): Promise<void>;
  result(id: string): Promise<unknown>;
}

type Names = {
  projects: Record<string, string>;
  sessions: Record<string, string>;
  sources: Record<string, string>;
};
/** The global task entry lives in the activity rail; presentation is shared UI. */
export function PublicTasks({
  additionalSource,
}: { additionalSource?: TaskCenterSource | undefined } = {}) {
  const nativeTasks = usePublicTasks();
  const tasks = [...nativeTasks, ...(additionalSource?.tasks ?? [])];
  const additional = (id: string) =>
    additionalSource?.tasks.some((task) => task.id === id);
  const [open, setOpen] = useState(false),
    [error, setError] = useState("");
  const [names, setNames] = useState<Names>({
    projects: {},
    sessions: {},
    sources: {},
  });
  const projectKey = JSON.stringify(
    [
      ...new Set(
        tasks
          .map((t) => t.binding.projectId)
          .filter((id): id is string => !!id),
      ),
    ].sort(),
  );
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void (async () => {
      const next: Names = { projects: {}, sessions: {}, sources: {} };
      const projects = await window.pal.projects.list().catch(() => undefined);
      for (const project of projects?.items ?? [])
        next.projects[project.id] = project.name;
      const projectIds = JSON.parse(projectKey) as string[];
      await Promise.allSettled(
        [null, ...projectIds].map(async (projectId) => {
          const sources = await window.pal.plugins
            .list(projectId)
            .catch(() => undefined);
          for (const source of sources?.plugins ?? [])
            next.sources[source.manifest.id] = source.manifest.name;
          if (projectId) {
            const sessions = await window.pal.conversations
              .list(projectId)
              .catch(() => undefined);
            if (sessions?.ok)
              for (const session of sessions.value)
                next.sessions[`${projectId}\0${session.id}`] = session.title;
          }
        }),
      );
      if (alive) setNames(next);
    })();
    return () => {
      alive = false;
    };
  }, [open, projectKey]);
  const run = (promise: Promise<unknown>) => {
    setError("");
    void promise.catch(() => setError("任务操作失败，请重试"));
  };
  return (
    <TaskCenter
      tasks={tasks.map((task) => ({
        ...task,
        sourceLabel: additional(task.id)
          ? additionalSource!.label
          : names.sources[task.owner] || "扩展任务",
        projectLabel: task.binding.projectId
          ? names.projects[task.binding.projectId] || "其他项目"
          : undefined,
        sessionLabel: task.binding.sessionId
          ? names.sessions[
              `${task.binding.projectId}\0${task.binding.sessionId}`
            ] || "其他会话"
          : undefined,
      }))}
      error={error}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setError("");
      }}
      onCancel={(id) =>
        run(
          additional(id)
            ? additionalSource!.cancel(id)
            : window.pal.publicHost.cancelTask(id),
        )
      }
      onDismiss={(id) =>
        run(
          additional(id)
            ? additionalSource!.dismiss(id)
            : window.pal.publicHost.dismissTask(id),
        )
      }
      onResult={(id) =>
        additional(id)
          ? additionalSource!.result(id)
          : window.pal.publicHost.taskResult(id)
      }
    />
  );
}
