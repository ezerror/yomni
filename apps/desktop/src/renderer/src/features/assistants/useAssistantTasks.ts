import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  unwrapHostResult,
  type AssistantSummary,
  type AssistantTask,
  type TaskSnapshot,
} from "@anypal/contracts";

/** Adapts the public assistant service to the existing shared task center. */
export function useAssistantTasks(assistants: readonly AssistantSummary[]) {
  const { t } = useTranslation("assistants");
  const [items, setItems] = useState<readonly AssistantTask[]>([]);
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const ids = JSON.stringify(
    assistants.map((assistant) => assistant.id).sort(),
  );
  useEffect(() => {
    let alive = true;
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      const tasks = (
        await Promise.all(
          (JSON.parse(ids) as string[]).map(async (id) =>
            unwrapHostResult(await window.pal.assistants.tasks(id)),
          ),
        )
      ).flat();
      if (alive && current === revision) setItems(tasks);
    };
    void refresh().catch((error) =>
      console.warn("Assistant tasks unavailable", error),
    );
    const stop = window.pal.assistants.onChanged(() => {
      void refresh().catch((error) =>
        console.warn("Assistant tasks unavailable", error),
      );
    });
    return () => {
      alive = false;
      stop();
    };
  }, [ids]);
  const tasks = useMemo<TaskSnapshot[]>(
    () =>
      items
        .filter((item) => !dismissed.includes(item.id))
        .map((item) => ({
          id: `assistant-task:${item.id}`,
          owner: "pal.app-assistants",
          title: item.title,
          revision: Date.parse(item.updatedAt),
          binding: {
            sessionId: item.sessionId,
            ...(item.projectId && item.projectId !== "independent"
              ? { projectId: item.projectId }
              : {}),
          },
          scope: "session",
          status:
            item.status === "completed"
              ? "succeeded"
              : item.status === "interrupted"
                ? "failed"
                : item.status,
          cancellable: item.status === "queued" || item.status === "running",
          startedAt: Date.parse(item.createdAt),
          ...(!["queued", "running"].includes(item.status)
            ? { endedAt: Date.parse(item.updatedAt) }
            : {}),
          resultAvailable: Boolean(item.result),
        })),
    [items, dismissed],
  );
  const cancel = useCallback(async (id: string) => {
    unwrapHostResult(
      await window.pal.assistants.cancelTask(
        id.slice("assistant-task:".length),
      ),
    );
  }, []);
  const dismiss = useCallback(async (id: string) => {
    setDismissed((current) => [...current, id.slice("assistant-task:".length)]);
  }, []);
  const result = useCallback(
    async (id: string) =>
      items.find((item) => `assistant-task:${item.id}` === id)?.result,
    [items],
  );
  return { tasks, cancel, dismiss, result, label: t("assistants") };
}
