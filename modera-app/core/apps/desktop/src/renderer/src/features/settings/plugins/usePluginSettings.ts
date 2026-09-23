import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@modera/contracts";
import type {
  DesktopApi,
  TranslationContribution,
  McpServerStatus,
} from "@modera/contracts";
import { i18n } from "../../../i18n";

export function usePluginSettings(projectId: string) {
  const { i18n: language } = useTranslation();
  const [mcp, setMcp] = useState<readonly McpServerStatus[]>([]);
  const [snapshot, setSnapshot] = useState<
    Awaited<ReturnType<DesktopApi["plugins"]["list"]>>
  >({ plugins: [], errors: [] });
  const [translations, setTranslations] = useState<
    readonly TranslationContribution[]
  >([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++revision.current;
    const [value, resources, servers] = await Promise.all([
      window.modera.plugins.list(projectId),
      window.modera.plugins.translations(projectId),
      window.modera.mcp.list(),
    ]);
    if (version !== revision.current) return;
    setSnapshot(value);
    setTranslations(resources);
    setMcp(servers);
  }, [projectId]);
  useEffect(() => {
    void refresh().catch((cause: unknown) => setError(String(cause)));
    return () => {
      revision.current++;
    };
  }, [refresh]);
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
  async function perform(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(String(cause));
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
  return { snapshot: localized, mcp, busy, error, perform };
}
