import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectCatalogEvent, ProjectSnapshot } from "@anypal/contracts";
import { useWorkbenchServices } from "../WorkbenchServices";

/** Project UI state observes the owner's versioned projection without desktop IPC invalidation events. */
export function useProjects() {
  const { projects } = useWorkbenchServices();
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const revision = useRef(-1);
  const current = useRef<AbortController | undefined>(undefined);
  const accept = useCallback((event: ProjectCatalogEvent) => {
    if (event.revision < revision.current) return;
    revision.current = event.revision;
    setSnapshot(event.snapshot);
    setError(undefined);
  }, []);
  const refresh = useCallback(async () => {
    const controller = current.current;
    if (!controller || controller.signal.aborted) return;
    const event = await projects.snapshot({ signal: controller.signal });
    if (!controller.signal.aborted && current.current === controller)
      accept(event);
  }, [projects, accept]);
  useEffect(() => {
    const controller = new AbortController();
    current.current = controller;
    revision.current = -1;
    const events = projects.changes({ signal: controller.signal });
    void (async () => {
      try {
        for await (const event of events)
          if (!controller.signal.aborted) accept(event);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause);
      }
    })();
    void refresh().catch((cause) => {
      if (!controller.signal.aborted) setError(cause);
    });
    return () => {
      controller.abort();
      void events.return?.();
    };
  }, [projects, accept, refresh]);
  const perform = useCallback(
    async (action: () => Promise<void>): Promise<void> => {
      setBusy(true);
      setError(undefined);
      try {
        await action();
        await refresh();
      } catch (cause) {
        setError(cause);
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );
  return { snapshot, error, busy, perform, refresh };
}
