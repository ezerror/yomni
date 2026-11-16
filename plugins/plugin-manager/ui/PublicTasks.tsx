import {
  useApplicationServices,
  scopedPlugins,
} from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import type { TaskSnapshot } from "@yomni/contracts";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { TaskCenter } from "@yomni/ui/tasks";
import { usePublicTasks } from "./task-store";

type Names = {
  projects: Record<string, string>;
  sessions: Record<string, string>;
  sources: Record<string, string>;
};
/** The global task entry lives in the activity rail; presentation is shared UI. */
export function PublicTasks({
  onOpen,
  onOpenChange,
}: {
  onOpen?:
    | ((task: TaskSnapshot, result: unknown) => void | Promise<unknown>)
    | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
} = {}) {
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const { t } = useTranslation("core");
  const tasks = usePublicTasks();
  const [open, setOpen] = useState(false),
    [error, setError] = useState("");
  const [names, setNames] = useState<Names>({
    projects: {},
    sessions: {},
    sources: { "yomni.host": "Yomni" },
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
        sources: { "yomni.host": "Yomni" },
      };
      const projects = await services.projects.list().catch(() => undefined);
      for (const project of projects?.items ?? [])
        next.projects[project.id] = project.name;
      const projectIds = JSON.parse(projectKey) as string[];
      await Promise.allSettled(
        [null, ...projectIds].map(async (projectId) => {
          const sources = await scopedPlugins(projectId, undefined, platform)
            .list()
            .catch(() => undefined);
          for (const source of sources?.plugins ?? [])
            next.sources[source.manifest.id] = source.manifest.name;
          if (projectId) {
            const sessions = await services.conversations
              .list(projectId)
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
  }, [open, projectKey, platform, services]);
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
        onOpenChange?.(next);
      }}
      onCancel={(id) => run(services.presentation.cancelTask({ id }))}
      onDismiss={(id) => run(services.presentation.dismissTask({ id }))}
      onResult={async (id) => {
        const result = await services.presentation.taskResult({ id });
        const task = tasks.find((item) => item.id === id);
        if (task) await onOpen?.(task, result);
        return result;
      }}
    />
  );
}

export default PublicTasks;
