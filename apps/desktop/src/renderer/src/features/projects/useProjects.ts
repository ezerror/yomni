import { useEffect, useState } from "react";
import type { ProjectSnapshot } from "@anypal/contracts";
import { PROJECT_CHANGE_EVENT } from "../../app/project-events";
import {
  reportOperationError,
  PROJECT_DIRECTORY_CHANGE_EVENT,
} from "../errors/operation-error-events";
export function useProjects() {
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.pal.projects
      .list()
      .then(setSnapshot)
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : String(cause)),
      );
  }, []);
  useEffect(() => {
    const refresh = () => {
      void window.pal.projects
        .list()
        .then(setSnapshot)
        .catch((cause) => {
          setSnapshot(null);
          setError(cause instanceof Error ? cause.message : String(cause));
        });
    };
    window.addEventListener(PROJECT_DIRECTORY_CHANGE_EVENT, refresh);
    const unsubscribe = window.pal.projects.onChanged(refresh);
    const pluginsChanged = window.pal.plugins.onUiChanged((event) => {
      if (!event.sessionId) refresh();
    });
    return () => {
      unsubscribe();
      pluginsChanged();
      window.removeEventListener(PROJECT_DIRECTORY_CHANGE_EVENT, refresh);
    };
  }, []);
  async function perform(
    action: () => Promise<void>,
    projectId?: string,
  ): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await action();
      const next = await window.pal.projects.list();
      if (snapshot?.activeId !== next.activeId)
        window.dispatchEvent(new Event(PROJECT_CHANGE_EVENT));
      setSnapshot(next);
    } catch (cause) {
      reportOperationError(cause, projectId ?? snapshot?.activeId);
      if (!snapshot)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  return { snapshot, error, busy, perform };
}
