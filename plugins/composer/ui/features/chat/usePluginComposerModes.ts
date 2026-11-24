import { domainUiRequest } from "../../app/project-scope";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@yomni/contracts";
import { usePluginUi, useUiSlotDirectory } from "@yomni/ui-runtime";

export function usePluginComposerModes() {
  const platform = useApplicationPlatform();
  const { projectId, sessionId, revisions } = usePluginUi();
  const { i18n } = useTranslation();
  const modes = useUiSlotDirectory("yomni.composer.before-input").filter(
    (item) => item.composerMode && (sessionId || item.scope === "project"),
  );
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState("");
  const revision = JSON.stringify(revisions);
  const ids = modes.map((item) => item.id).join("\n");
  useEffect(() => {
    let active = true;
    setEnabled({});
    void Promise.all(
      modes.map(async (item) => {
        try {
          const view = await platform.ui.uiRequest(
            domainUiRequest({
              id: item.id,
              projectId,
              sessionId,
              locale: i18n.language,
            }),
          );
          return [
            item.id,
            (view.data as { enabled?: boolean } | undefined)?.enabled === true,
          ] as const;
        } catch {
          return [item.id, false] as const;
        }
      }),
    ).then((values) => {
      if (active) setEnabled(Object.fromEntries(values));
    });
    return () => {
      active = false;
    };
  }, [projectId, sessionId, ids, revision, i18n.language]);

  async function setMode(id: string, value: boolean): Promise<void> {
    const item = modes.find((candidate) => candidate.id === id);
    if (!item?.composerMode || busy) return;
    setBusy(id);
    try {
      const view = await platform.ui.uiRequest(
        domainUiRequest({
          id,
          projectId,
          sessionId,
          locale: i18n.language,
          action: {
            id: item.composerMode.action,
            value: JSON.stringify({ enabled: value }),
          },
        }),
      );
      setEnabled((current) => ({
        ...current,
        [id]:
          (view.data as { enabled?: boolean } | undefined)?.enabled === true,
      }));
    } finally {
      setBusy("");
    }
  }
  return {
    modes: modes.map((item) => ({
      ...localizeMetadata(item.composerMode!, i18n.language),
      id: item.id,
      enabled: enabled[item.id] === true,
    })),
    busy: !!busy,
    setMode,
  };
}
