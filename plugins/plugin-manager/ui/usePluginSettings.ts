import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";

import { observePluginChanges } from "@anypal/plugin-sdk/application-clients";
import { readPluginCatalog } from "./catalog";
import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@anypal/contracts";

export function usePluginSettings(projectId: string, sessionId?: string) {
  const platform = useApplicationPlatform();
  const { i18n: language } = useTranslation();
  const [snapshot, setSnapshot] = useState<
    import("@anypal/contracts/plugin-catalog").PluginCatalogSnapshot
  >({ plugins: [], errors: [] });
  const [globalOperations, setGlobalOperations] = useState(0);
  const pendingPlugins = useRef(new Set<string>());
  const [pendingPluginIds, setPendingPluginIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [errorCause, setErrorCause] = useState<unknown>(null);
  const clearError = () => setErrorCause(null);
  const revision = useRef(0);
  const refresh = useCallback(
    async (rescan = false) => {
      const version = ++revision.current;
      const value = await readPluginCatalog(platform, null, undefined, {
        refresh: rescan,
      });
      if (version !== revision.current) return;
      setSnapshot(value);
    },
    [projectId],
  );
  useEffect(() => {
    // Entering plugin settings is an explicit catalog inspection. Ordinary UI
    // invalidations below read the committed snapshot without rescanning disk.
    void refresh(true).catch(setErrorCause);
    return () => {
      revision.current++;
    };
  }, [refresh]);
  useEffect(
    () =>
      observePluginChanges((event) => {
        if (!event.sessionId || event.sessionId === sessionId)
          void refresh().catch(setErrorCause);
      }, platform),
    [refresh, sessionId],
  );
  async function perform(
    action: () => Promise<void>,
    onError?: (cause: unknown) => void,
    pluginId?: string,
  ): Promise<void> {
    if (pluginId) {
      if (pendingPlugins.current.has(pluginId)) return;
      pendingPlugins.current.add(pluginId);
      setPendingPluginIds(new Set(pendingPlugins.current));
    } else {
      setGlobalOperations((count) => count + 1);
    }
    clearError();
    try {
      await action();
      await refresh();
    } catch (cause) {
      if (onError) onError(cause);
      else setErrorCause(cause);
    } finally {
      if (pluginId) {
        pendingPlugins.current.delete(pluginId);
        setPendingPluginIds(new Set(pendingPlugins.current));
      } else {
        setGlobalOperations((count) => count - 1);
      }
    }
  }
  const localized = useMemo(
    () => ({
      ...snapshot,
      plugins: snapshot.plugins.map((item) => ({
        ...item,
        manifest: localizeMetadata(item.manifest, language.language),
        toolDefinitions: item.toolDefinitions.map((tool) =>
          localizeMetadata(tool, language.language),
        ),
        skills: item.skills.map((skill) =>
          localizeMetadata(skill, language.language),
        ),
      })),
    }),
    [snapshot, language.language],
  );
  return {
    snapshot: localized,
    busy: globalOperations > 0,
    pendingPluginIds,
    errorCause,
    clearError,
    perform,
  };
}
