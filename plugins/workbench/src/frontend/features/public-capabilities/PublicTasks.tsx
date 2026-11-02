import { workbenchServices, observePublicTasks } from "../../services";
import { scopedPlugins } from "../../services";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { TaskCenter } from "@anypal/ui/tasks";
import { usePublicTasks } from "./task-store";

type Names = {
  projects: Record<string, string>;
  sessions: Record<string, string>;
  sources: Record<string, string>;
};
/** The global task entry lives in the activity rail; presentation is shared UI. */
export function PublicTasks() {
  const { t } = useTranslation("core");
  const tasks = usePublicTasks();
  const [open, setOpen] = useState(false),
    [error, setError] = useState("");
  const [names, setNames] = useState<Names>({
    projects: {},
    sessions: {},
    sources: { "pal.host": "PAL" },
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
      const next: Names = {
        projects: {},
        sessions: {},
        sources: { "pal.host": "PAL" },
      };
      const projects = await workbenchServices()
        .projects.list()
        .catch(() => undefined);
      for (const project of projects?.items ?? [])
        next.projects[project.id] = project.name;
      const projectIds = JSON.parse(projectKey) as string[];
      await Promise.allSettled(
        [null, ...projectIds].map(async (projectId) => {
          const sources = await scopedPlugins(projectId, undefined)
            .list()
            .catch(() => undefined);
          for (const source of sources?.plugins ?? [])
            next.sources[source.manifest.id] = source.manifest.name;
          if (projectId) {
            const sessions = await workbenchServices()
              .conversations.list(projectId)
              .catch(() => undefined);
            if (sessions)
              for (const session of sessions)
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
    void promise.catch(() => setError(t("publicTasks.actionFailed")));
  };
  return (
    <TaskCenter
      tasks={tasks.map((task) => ({
        ...task,
        sourceLabel: names.sources[task.owner] || t("publicTasks.extension"),
        projectLabel: task.binding.projectId
          ? names.projects[task.binding.projectId] ||
            t("publicTasks.otherProject")
          : undefined,
        sessionLabel: task.binding.sessionId
          ? names.sessions[
              `${task.binding.projectId}\0${task.binding.sessionId}`
            ] || t("publicTasks.otherConversation")
          : undefined,
      }))}
      error={error}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setError("");
      }}
      onCancel={(id) =>
        run(workbenchServices().presentation.cancelTask({ id }))
      }
      onDismiss={(id) =>
        run(workbenchServices().presentation.dismissTask({ id }))
      }
      onResult={(id) => workbenchServices().presentation.taskResult({ id })}
    />
  );
}
