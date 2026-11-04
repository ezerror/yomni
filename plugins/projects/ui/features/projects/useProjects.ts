import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import {
  useApplicationServices,
  observeServiceEvents,
  observePluginChanges,
  affectsPluginDeclarations,
} from "@anypal/plugin-sdk/application-clients";
import { useEffect, useRef, useState } from "react";
import { createLatestRefresh } from "@anypal/ui-runtime/latest-refresh";
import type { ProjectSnapshot } from "@anypal/contracts";
import metadata from "../../../package.json";
import { reportOperationError } from "../errors/operation-error-events";

const independentSnapshot: ProjectSnapshot = {
  activeId: "independent",
  items: [],
};

/** Project availability changes the project controls, never the workbench's lifetime. */
export function useProjects() {
  const services = useApplicationServices();
  const platform = useApplicationPlatform();
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    let alive = true,
      version = 0,
      binding: string | undefined;
    let stopProjects: (() => void) | undefined;
    const latest = createLatestRefresh(async (isCurrent) => {
      const request = ++version;
      try {
        const catalog = await services.plugins.list();
        if (!alive || request !== version || !isCurrent()) return;
        const connection = catalog.plugins
          .find((item) => item.manifest.id === metadata.pal.id)
          ?.serviceConnections?.find((item) => item.alias === "projects");
        const nextBinding =
          connection?.state === "connected" ||
          connection?.state === "provider-deferred"
            ? JSON.stringify(connection.binding)
            : undefined;
        if (binding !== nextBinding) {
          stopProjects?.();
          binding = nextBinding;
          stopProjects = binding
            ? observeServiceEvents(
                (signal) => services.projects.changes({ signal }),
                (event) => {
                  if (alive) {
                    setSnapshot(event.snapshot);
                    setError("");
                  }
                },
              )
            : undefined;
        }
        const next = binding
          ? await services.projects.list()
          : independentSnapshot;
        if (alive && request === version && isCurrent()) {
          setSnapshot(next);
          setError("");
        }
      } catch (cause) {
        if (!alive || request !== version || !isCurrent()) return;
        console.warn("Project view refresh failed", cause);
        setSnapshot(independentSnapshot);
        setError("unavailable");
      }
    });
    refresh.current = latest.refresh;
    const changed = () => {
      void refresh.current();
    };
    changed();
    const stopPlugins = observePluginChanges((event) => {
      if (
        affectsPluginDeclarations(event) ||
        (event.kind === "connections" &&
          (!event.owner || event.owner === metadata.pal.id))
      )
        changed();
    }, platform);
    return () => {
      alive = false;
      latest.dispose();
      stopPlugins();
      stopProjects?.();
    };
  }, [services, platform]);
  async function perform(
    action: () => Promise<void>,
    projectId?: string,
  ): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh.current();
    } catch (cause) {
      reportOperationError(cause, projectId ?? snapshot?.activeId);
    } finally {
      setBusy(false);
    }
  }
  return { snapshot, error, busy, perform };
}
