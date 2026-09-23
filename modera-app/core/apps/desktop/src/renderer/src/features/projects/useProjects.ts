import { useEffect, useState } from "react";
import type { ProjectSnapshot } from "@modera/contracts";
export function useProjects() {
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.modera.projects
      .list()
      .then(setSnapshot)
      .catch((cause: unknown) => setError(String(cause)));
  }, []);
  async function perform(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await action();
      setSnapshot(await window.modera.projects.list());
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }
  return { snapshot, error, busy, perform };
}
