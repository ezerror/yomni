import * as React from "react";
import { observePluginChanges } from "@anypal/plugin-sdk/application-clients";
import { applicationPlatform } from "@anypal/plugin-sdk/application";
import { createSlotsApi } from "@anypal/plugin-sdk/slots";
import {
  WORKSPACE_MODE_SLOT,
  type PluginSlotItem,
  type PluginSlotMount,
} from "@anypal/contracts";
import {
  workspaceModeEntries,
  selectWorkspaceMode,
  loadContributionComponent,
} from "@anypal/ui-runtime";
export function useWorkspaceModes(
  account: string,
  projectId: string,
  locale: string,
) {
  const key = `pal.workspace-mode.v1:${account}`;
  const [saved, setSaved] = React.useState(
    () => localStorage.getItem(key) ?? "",
  );
  const [source, setSource] = React.useState<{
    mount: PluginSlotMount;
    items: readonly PluginSlotItem[];
    locale: string;
  }>();
  const current = React.useRef({ projectId, locale });
  current.current = { projectId, locale };
  React.useEffect(() => {
    let alive = true;
    let mounted: PluginSlotMount | undefined;
    let stop: (() => void) | undefined;
    const api = createSlotsApi(
      (request) =>
        applicationPlatform().ui.slotCall({
          slot: WORKSPACE_MODE_SLOT,
          locale: current.current.locale,
          request,
        }),
      (listener) => observePluginChanges(() => listener()),
      (source, name, own) =>
        loadContributionComponent(source, name, applicationPlatform(), own),
    );
    void api
      .mount({
        slot: WORKSPACE_MODE_SLOT,
        context: { locale: current.current.locale },
      })
      .then((mount) => {
        mounted = mount;
        if (!alive) {
          void mount.dispose();
          return;
        }
        stop = mount.subscribe(
          (snapshot) => {
            if (alive)
              setSource({
                mount,
                items: snapshot.contributions,
                locale: String(snapshot.context.locale ?? ""),
              });
          },
          () => {
            if (alive) setSource(undefined);
          },
        );
      })
      .catch((error) => console.warn("Workspace modes unavailable", error));
    return () => {
      alive = false;
      stop?.();
      void mounted?.dispose();
    };
  }, [account]);
  React.useEffect(() => {
    if (source && source.locale !== locale)
      void source.mount
        .update({ context: { locale } })
        .catch((error) =>
          console.warn("Workspace mode locale update failed", error),
        );
  }, [source?.mount, source?.locale, locale]);
  const entries = React.useMemo(
    () =>
      source ? workspaceModeEntries(source.mount, source.items, locale) : [],
    [source, locale],
  );
  const active = selectWorkspaceMode(entries, saved);
  const select = (id: string) => {
    if (!entries.some((entry) => entry.item.id === id)) return;
    localStorage.setItem(key, id);
    setSaved(id);
  };
  return { entries, active, select };
}
