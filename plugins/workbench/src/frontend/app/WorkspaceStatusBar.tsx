import type { ApplicationLayoutRegions } from "@yomni/contracts/application-ui";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { localizeMetadata, type MetadataLocales } from "@yomni/contracts";
import { StatusBar } from "@yomni/ui";
import {
  ActionBarLayoutProvider,
  OverflowActionBar,
  useActionBarLayoutMenu,
} from "@yomni/ui/chat";
import { SlidersHorizontal } from "@yomni/ui/icons";
import {
  useActionBarLabels,
  useApplicationContributions,
  usePanels,
} from "@yomni/ui-runtime";
import { useTranslation } from "react-i18next";

type Scope = NonNullable<ApplicationLayoutRegions["statusBar"]>;

const noSubscription = () => () => {};
type Session = { id: Scope["sessionId"] };

function useStatusContributions(
  projectId: Scope["projectId"],
  session: Session | undefined,
) {
  const { i18n } = useTranslation();
  const context = {
    projectId,
    sessionId: session?.id || undefined,
    locale: i18n.language,
  };
  const start = useApplicationContributions({
    slot: "yomni.app-shell.status-bar.start",
    context,
    active: !!session,
    preload: true,
  });
  const end = useApplicationContributions({
    slot: "yomni.app-shell.status-bar.end",
    context,
    active: !!session,
    preload: true,
  });
  return { start, end };
}

export function WorkspaceStatusBar(props: Scope) {
  const scope = useSyncExternalStore(
    props.conversationScope?.subscribe ?? noSubscription,
    props.conversationScope?.getSnapshot ?? (() => props),
  );
  const { t } = useTranslation();
  const recent = useRef<{
    projectId: Scope["projectId"];
    sessions: readonly (Session | undefined)[];
    active: number;
  } | undefined>(undefined);
  const { projectId } = props;
  const { sessionId } = scope;
  // Keep the current and previous slot mounts warm, with one visible bar.
  const previous =
    recent.current?.projectId === projectId ? recent.current : undefined;
  const sessions = [...(previous?.sessions ?? [])];
  const current = sessions.findIndex(
    (session) => session && session.id === sessionId,
  );
  const active = current >= 0 ? current : previous?.active === 0 ? 1 : 0;
  sessions[active] = { id: sessionId };
  const first = useStatusContributions(projectId, sessions[0]);
  const second = useStatusContributions(projectId, sessions[1]);
  useLayoutEffect(() => {
    recent.current = { projectId, sessions, active };
  }, [projectId, sessionId]);
  return (
    <ActionBarLayoutProvider
      labels={{
        title: t("statusBar.edit"),
        resetGroup: t("actionBar.resetGroup"),
        done: t("actionBar.done"),
      }}
    >
      <WorkspaceStatusBarItems
        {...props}
        {...scope}
        slots={active === 0 ? first : second}
      />
    </ActionBarLayoutProvider>
  );
}

function WorkspaceStatusBarItems({
  projectId,
  sessionId,
  profileId,
  remoteWorkspace,
  onOpenSettings,
  onOpenConversation,
  slots: { start, end },
}: Scope & { slots: ReturnType<typeof useStatusContributions> }) {
  const { i18n, t } = useTranslation();
  const layout = useActionBarLayoutMenu();
  const labels = {
    ...useActionBarLabels(),
    more: t("statusBar.more"),
    edit: t("statusBar.edit"),
  };
  const panels = usePanels();
  const ownerProps = {
    locale: i18n.language,
    projectId,
    sessionId,
    profileId,
    remoteWorkspace,
    workspaceAvailable: remoteWorkspace !== undefined,
    onOpenSettings,
    onOpenConversation,
    getPanelActions: (target: {
      id: string;
      resource?: string | undefined;
      projectId?: string | undefined;
      sessionId?: string | undefined;
    }) => {
      if (target.projectId !== projectId || !target.sessionId) return undefined;
      const matches = panels.tabs.filter(
        (tab) =>
          tab.id === target.id &&
          tab.resource === target.resource &&
          tab.sessionId === target.sessionId,
      );
      const tab = matches.length === 1 ? matches[0] : undefined;
      if (!tab) return undefined;
      return {
        select: () => panels.select(tab.key),
        close: () => panels.close(tab.key),
      };
    },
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
          defaultPlacement:
            item.content.defaultPlacement === "hidden"
              ? ("hidden" as const)
              : undefined,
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
      collapseEmpty
      preferenceKey={`yomni.slot-layout.status-bar.${side}.v1`}
      editorGroup={{
        title: t(side === "start" ? "statusBar.left" : "statusBar.right"),
        order: side === "start" ? 0 : 1,
      }}
    />
  );
  // The bar is window chrome; changing session-scoped contributions must not
  // change the size or border of the conversation above it.
  return (
    <StatusBar
      label={t("statusBar.label")}
      start={render(start, "start")}
      end={render(end, "end")}
      contextMenu={[
        { label: labels.edit, icon: SlidersHorizontal, onSelect: layout.open },
      ]}
    />
  );
}
