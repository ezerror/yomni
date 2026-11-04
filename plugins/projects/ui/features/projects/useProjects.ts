import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import {
  useApplicationServices,
  observeServiceEvents,
  observePluginChanges,
} from "@anypal/plugin-sdk/application-clients";
import { useEffect, useRef, useState } from "react";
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
    refresh.current = async () => {
      const request = ++version;
      try {
        const catalog = await services.plugins.list();
        if (!alive || request !== version) return;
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
        if (alive && request === version) {
          setSnapshot(next);
          setError("");
        }
      } catch (cause) {
        if (!alive || request !== version) return;
        console.warn("Project view refresh failed", cause);
        setSnapshot(independentSnapshot);
        setError("unavailable");
      }
    };
    const changed = () => {
      void refresh.current();
    };
    changed();
    const stopPlugins = observePluginChanges((event) => {
      if (event.kind !== "content" || event.codeChanged) changed();
    }, platform);
    return () => {
      alive = false;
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
