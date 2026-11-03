import { useEffect, useState } from "react";
import type { ConversationExecutorCatalog } from "@anypal/contracts";
import {
  observeServiceEvents,
  useApplicationServices,
} from "@anypal/plugin-sdk/application-clients";
import { domainProjectId } from "../../app/project-scope";

interface Snapshot {
  scope: string;
  catalog?: ConversationExecutorCatalog | undefined;
  loading: boolean;
  failed: boolean;
}

/** Keep the last successful catalog while its owning service refreshes it. */
export function useExecutorCatalog({
  accountKey,
  projectId,
  sessionId,
  enabled,
  retry,
}: {
  accountKey: string;
  projectId: string;
  sessionId?: string | undefined;
  enabled: boolean;
  retry: number;
}) {
  const services = useApplicationServices();
  const scope = JSON.stringify([accountKey, projectId, sessionId]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const current = snapshot?.scope === scope ? snapshot : undefined;

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const project = domainProjectId(projectId);
    const context = {
      ...(project ? { projectId: project } : {}),
      ...(sessionId ? { sessionId } : {}),
      signal: controller.signal,
    };
    let running = false;
    let pending = false;
    const refresh = async () => {
      if (running) {
        pending = true;
        return;
      }
      running = true;
      setSnapshot((previous) => ({
        scope,
        catalog: previous?.scope === scope ? previous.catalog : undefined,
        loading: true,
        failed: false,
      }));
      try {
        const catalog = await services.executors.list(context);
        if (!controller.signal.aborted)
          setSnapshot({ scope, catalog, loading: false, failed: false });
      } catch {
        if (!controller.signal.aborted)
          setSnapshot((previous) => ({
            scope,
            catalog: previous?.scope === scope ? previous.catalog : undefined,
            loading: false,
            failed: true,
          }));
      } finally {
        running = false;
        if (pending && !controller.signal.aborted) {
          pending = false;
          void refresh();
        }
      }
    };
    const unsubscribe = observeServiceEvents(
      (signal) => services.executors.changes({ ...context, signal }),
      () => void refresh(),
    );
    void refresh();
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [accountKey, projectId, sessionId, enabled, retry, scope, services]);

  return {
    catalog: current?.catalog,
    loading: enabled && (current?.loading ?? true),
    failed: current?.failed ?? false,
  };
}
