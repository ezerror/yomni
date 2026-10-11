import { useEffect, useState } from "react";
import type { ProjectSnapshot } from "@modera/contracts";
import { PROJECT_CHANGE_EVENT } from "../../app/project-events";
export function useProjects() {
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.modera.projects
      .list()
      .then(setSnapshot)
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : String(cause)),
      );
  }, []);
  async function perform(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await action();
      const next = await window.modera.projects.list();
      if (snapshot?.activeId !== next.activeId)
        window.dispatchEvent(new Event(PROJECT_CHANGE_EVENT));
      setSnapshot(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  return { snapshot, error, busy, perform };
}
