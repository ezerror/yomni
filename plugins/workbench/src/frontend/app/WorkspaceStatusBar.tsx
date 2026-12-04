import type { ApplicationLayoutRegions } from "@yomni/contracts/application-ui";
import { memo, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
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
  SurfacePreparation,
} from "@yomni/ui-runtime";
import { useTranslation } from "react-i18next";

type Scope = NonNullable<ApplicationLayoutRegions["statusBar"]>;

const noSubscription = () => () => {};
const noPreparation = () => undefined;
type Preparation = NonNullable<NonNullable<Scope["conversationScope"]>["preparation"]>;

function useStatusContributions({ projectId, sessionId }: Scope) {
  const { i18n } = useTranslation();
  const context = {
    projectId,
    sessionId: sessionId || undefined,
    locale: i18n.language,
  };
  const start = useApplicationContributions({
    slot: "yomni.app-shell.status-bar.start",
    context,
    preload: true,
  });
  const end = useApplicationContributions({
    slot: "yomni.app-shell.status-bar.end",
    context,
    preload: true,
  });
  return { start, end };
}

export function WorkspaceStatusBar(props: Scope) {
  const scope = useSyncExternalStore(
    props.conversationScope?.subscribe ?? noSubscription,
    props.conversationScope?.getSnapshot ?? (() => props),
  );
  const preparation = props.conversationScope?.preparation;
  const staged = useSyncExternalStore(
    preparation?.subscribe ?? noSubscription,
    preparation?.getSnapshot ?? noPreparation,
  );
  const recent = useRef<{
    projectId: Scope["projectId"];
    sessions: readonly Scope[];
  } | undefined>(undefined);
  const { projectId } = props;
  const cached = recent.current;
  const previous = cached && cached.projectId === projectId ? cached.sessions : [];
  const keep = (selection: typeof scope): Scope => {
    const saved = previous.find((session) => session.sessionId === selection.sessionId);
    if (saved && saved.profileId === selection.profileId &&
        saved.remoteWorkspace === selection.remoteWorkspace &&
        saved.onOpenSettings === props.onOpenSettings &&
        saved.onOpenConversation === props.onOpenConversation) return saved;
    return { ...props, ...selection };
  };
  const active = keep(scope);
  const pending = staged && staged.sessionId !== active.sessionId ? keep(staged) : undefined;
  const inactive = previous.find((session) =>
    session.sessionId !== active.sessionId && (!pending || session.sessionId !== pending.sessionId));
  const sessions = [active, pending, inactive].filter((session) => session !== undefined);
  useLayoutEffect(() => {
    recent.current = { projectId, sessions };
  });
  return (
    <div className="workspace-status-bars">
      {[...sessions].sort((a, b) => (a.sessionId ?? "").localeCompare(b.sessionId ?? "")).map((session) => (
        <div
          key={JSON.stringify([projectId, session.sessionId])}
          className="workspace-status-bar-view"
          data-status-active={session === active}
        >
          <PreparedStatusBar
            scope={session}
            settle={preparation?.settle}
            release={preparation?.release}
          />
        </div>
      ))}
    </div>
  );
}

const PreparedStatusBar = memo(function PreparedStatusBar({ scope, settle, release }: {
  scope: Scope;
  settle?: Preparation["settle"] | undefined;
  release?: Preparation["release"] | undefined;
}) {
  const { sessionId } = scope;
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => () => {
    if (sessionId) release?.(sessionId);
  }, [sessionId, release]);
  if (!sessionId || !settle) return <ScopedStatusBar scope={scope} />;
  return (
    <div className="workspace-status-preparation" data-status-prepared={ready}>
      <SurfacePreparation
        onReady={() => {
          setReady(true);
          settle(sessionId);
        }}
        onError={(error) => settle(sessionId, error)}
      >
        <ScopedStatusBar scope={scope} />
      </SurfacePreparation>
    </div>
  );
});

const ScopedStatusBar = memo(function ScopedStatusBar({ scope }: { scope: Scope }) {
  const { t } = useTranslation();
  const slots = useStatusContributions(scope);
  return (
    <ActionBarLayoutProvider
      labels={{
        title: t("statusBar.edit"),
        resetGroup: t("actionBar.resetGroup"),
        done: t("actionBar.done"),
      }}
    >
      <WorkspaceStatusBarItems {...scope} slots={slots} />
    </ActionBarLayoutProvider>
  );
});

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
