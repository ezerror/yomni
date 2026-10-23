import { readPluginCatalog } from "../../../app/plugin-catalog";
import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@modera/contracts";
import type {
  DesktopApi,
  TranslationContribution,
  McpServerStatus,
} from "@modera/contracts";
import { i18n } from "../../../i18n";

export function usePluginSettings(
  projectId: string,
  sessionId?: string,
  scope: "global" | "project" = "project",
) {
  const { i18n: language } = useTranslation();
  const [mcp, setMcp] = useState<readonly McpServerStatus[]>([]);
  const [snapshot, setSnapshot] = useState<
    Awaited<ReturnType<DesktopApi["plugins"]["list"]>>
  >({ plugins: [], errors: [] });
  const [translations, setTranslations] = useState<
    readonly TranslationContribution[]
  >([]);
  const [busy, setBusy] = useState(false);
  const [errorCause, setErrorCause] = useState<unknown>(null);
  const clearError = () => setErrorCause(null);
  const revision = useRef(0);
  const refresh = useCallback(
    async (rescan = false) => {
      const version = ++revision.current;
      const [value, resources, servers] = await Promise.all([
        readPluginCatalog(
          scope === "global" ? null : projectId,
          scope === "global" ? undefined : sessionId,
          { refresh: rescan },
        ),
        window.modera.plugins.translations(projectId),
        window.modera.mcp.list({
          projectId: scope === "global" ? null : projectId,
          ...(sessionId ? { sessionId } : {}),
        }),
      ]);
      if (version !== revision.current) return;
      setSnapshot(value);
      setTranslations(resources);
      setMcp(servers);
    },
    [projectId, sessionId, scope],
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
      window.modera.plugins.onUiChanged((event) => {
        if (!event.sessionId || event.sessionId === sessionId)
          void refresh().catch(setErrorCause);
      }),
    [refresh, sessionId],
  );
  useEffect(() => {
    for (const entry of translations)
      for (const [locale, messages] of Object.entries(entry.resources))
        i18n.addResourceBundle(locale, entry.namespace, messages);
    return () => {
      for (const entry of translations)
        for (const locale of Object.keys(entry.resources))
          i18n.removeResourceBundle(locale, entry.namespace);
    };
  }, [translations]);
  async function perform(
    action: () => Promise<void>,
    onError?: (cause: unknown) => void,
  ): Promise<void> {
    setBusy(true);
    clearError();
    try {
      await action();
      await refresh();
    } catch (cause) {
      if (onError) onError(cause);
      else setErrorCause(cause);
    } finally {
      setBusy(false);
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
    mcp,
    busy,
    errorCause,
    clearError,
    perform,
  };
}
