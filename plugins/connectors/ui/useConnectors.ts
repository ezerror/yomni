import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { observePluginChanges } from "@yomni/plugin-sdk/application-clients";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ConnectorCatalogEntry,
  ConnectorInstance,
  McpServerStatus,
} from "@yomni/contracts";
import { readPluginCatalog } from "./catalog";

export function useConnectors(
  projectId: string | null,
  sessionId: string | undefined,
  level: "global" | "project",
) {
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const scope = useMemo(
    () => ({
      projectId: level === "global" ? null : projectId,
      ...(level !== "global" && sessionId ? { sessionId } : {}),
    }),
    [level, projectId, sessionId],
  );
  const [catalog, setCatalog] = useState<readonly ConnectorCatalogEntry[]>([]);
  const [instances, setInstances] = useState<readonly ConnectorInstance[]>([]);
  const [custom, setCustom] = useState<readonly McpServerStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const version = useRef(0);
  const running = useRef(false);
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const refresh = useCallback(async () => {
    if (scope !== activeScope.current) return;
    const current = ++version.current;
    try {
      // Admit the scope before projecting plugin contributions and connector availability.
      await readPluginCatalog(platform, scope.projectId, scope.sessionId);
      const [entries, rows, servers] = await Promise.all([
        services.connectors.catalog(scope),
        services.connectors.list(scope),
        services.mcp.list(scope),
      ]);
      if (scope !== activeScope.current || current !== version.current) return;
      setCatalog(entries);
      setInstances(rows);
      setCustom(servers);
      setLoading(false);
    } catch (cause) {
      if (scope === activeScope.current && current === version.current)
        throw cause;
    }
  }, [scope]);
  useEffect(() => {
    setLoading(true);
    void refresh().catch((cause) => {
      setError(cause);
      setLoading(false);
    });
    return () => {
      version.current++;
    };
  }, [refresh]);
  useEffect(
    () =>
      observePluginChanges(() => {
        void refresh().catch(setError);
      }, platform),
    [refresh],
  );
  const perform = async (action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause);
    } finally {
      try {
        await refresh();
      } catch (cause) {
        setError(cause);
      }
      running.current = false;
      setBusy(false);
    }
  };
  return {
    scope,
    catalog,
    instances,
    custom,
    loading,
    busy,
    error,
    clearError: () => setError(null),
    perform,
  };
}
