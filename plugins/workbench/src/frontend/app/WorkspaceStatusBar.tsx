import type { ApplicationLayoutRegions } from "@yomni/contracts/application-ui";
import { localizeMetadata, type MetadataLocales } from "@yomni/contracts";
import { StatusBar } from "@yomni/ui";
import { OverflowActionBar } from "@yomni/ui/chat";
import {
  useActionBarLabels,
  useApplicationContributions,
  usePanels,
} from "@yomni/ui-runtime";
import { useTranslation } from "react-i18next";

type Scope = NonNullable<ApplicationLayoutRegions["statusBar"]>;

export function WorkspaceStatusBar({
  projectId,
  sessionId,
  profileId,
  remoteWorkspace,
  onOpenSettings,
}: Scope) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const labels = {
    ...useActionBarLabels(),
    more: zh ? "更多状态" : "More status items",
    edit: zh ? "编辑状态栏" : "Edit status bar",
  };
  const panels = usePanels();
  const context = {
    ...(projectId ? { projectId } : {}),
    ...(sessionId ? { sessionId } : {}),
    locale: i18n.language,
  };
  const start = useApplicationContributions({
    slot: "yomni.app-shell.status-bar.start",
    context,
  });
  const end = useApplicationContributions({
    slot: "yomni.app-shell.status-bar.end",
    context,
  });
  const ownerProps = {
    locale: i18n.language,
    projectId,
    sessionId,
    profileId,
    remoteWorkspace,
    workspaceAvailable: remoteWorkspace !== undefined,
    onOpenSettings,
    onOpenPanel: (id: string, title: string, region?: "bottom" | "right") => {
      const tab = panels.tabs.find((value) => value.id === id);
      if (tab) panels.select(tab.key);
      else panels.open(id, title, undefined, undefined, region);
    },
  };
  const render = (slot: typeof start, side: "start" | "end") => (
    <OverflowActionBar
      items={[...slot.items]
        .sort(
          (a, b) =>
            Number(a.content.order ?? 0) - Number(b.content.order ?? 0) ||
            a.id.localeCompare(b.id),
        )
        .map((item) => ({
          id: item.id,
          label:
            typeof item.content.title === "string"
              ? localizeMetadata(
                  item.content as { title: string; locales?: MetadataLocales },
                  i18n.language,
                ).title
              : undefined,
          children: slot.render([item], ownerProps),
        }))}
      labels={labels}
      placement="above-end"
      preferenceKey={`yomni.slot-layout.status-bar.${side}.v1`}
    />
  );
  if (!start.items.length && !end.items.length) return null;
  return (
    <StatusBar
      label={zh ? "状态栏" : "Status bar"}
      start={render(start, "start")}
      end={render(end, "end")}
    />
  );
}
