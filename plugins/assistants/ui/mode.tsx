import * as React from "react";
import {
  unwrapHostResult,
  type PluginWorkspaceModeProps,
  type SessionId,
} from "@yomni/contracts";
import { Button, DialogNotice } from "@yomni/ui";
import { I18nextProvider, useTranslation } from "react-i18next";
import { AssistantList } from "./assistant-components";
import { client, configureClient } from "./client";
import {
  AssistantNavigation,
  assistantConversationReady,
  assistantNavigationPending,
  conversationLocationKey,
  type AssistantConversationOwnership,
} from "./assistant-navigation";
import { i18n } from "./i18n";
import { onOperationError, reportOperationError } from "./operation-errors";
import { useAssistantControls } from "./AssistantControls";
import { useAssistants } from "./useAssistants";
import "./assistant-i18n";
import assistantCss from "./assistants.css";
import controlsCss from "./assistant-controls.css";
import memoryCss from "./assistant-memory.css";
import modeCss from "./mode.css";
import { AssistantAvatar } from "@yomni/ui";

export default function AssistantMode(
  props: PluginWorkspaceModeProps<React.ReactNode>,
) {
  configureClient(props.api, props.snapshot);
  React.useEffect(() => {
    void i18n.changeLanguage(props.snapshot.locale);
  }, [props.snapshot.locale]);
  return (
    <>
      <style>{assistantCss + controlsCss + memoryCss + modeCss}</style>
      <I18nextProvider i18n={i18n}>
        <AssistantWorkspace {...props} />
      </I18nextProvider>
    </>
  );
}

function AssistantWorkspace({
  api,
  snapshot,
  renderLayout,
  renderNativeConversation,
}: PluginWorkspaceModeProps<React.ReactNode>) {
  const { t } = useTranslation("assistants");
  const assistants = useAssistants();
  const selectionKey = `pal.app-assistants:selected:${snapshot.accountKey}`;
  const [selected, setSelected] = React.useState(
    () => localStorage.getItem(selectionKey) ?? "",
  );
  const active =
    assistants.items.find((item) => item.id === selected) ??
    assistants.items[0];
  const [opening, setOpening] = React.useState(false);
  const [draftRequest, setDraftRequest] = React.useState<{ id: string }>();
  const [openFailed, setOpenFailed] = React.useState(false);
  const [ownership, setOwnership] =
    React.useState<AssistantConversationOwnership>();
  const [pendingProfile, setPendingProfile] = React.useState<string>();
  const [overviewOpen, setOverviewOpen] = React.useState(false);
  const [operationFailed, setOperationFailed] = React.useState(false);
  const [workspaceFailed, setWorkspaceFailed] = React.useState(false);
  const locationKey = conversationLocationKey(snapshot);
  const navigation = React.useRef(new AssistantNavigation(snapshot));
  const externalLocation = React.useRef<string | undefined>(undefined);
  const navigationChange = navigation.current.observe(snapshot);
  if (navigationChange === "external")
    externalLocation.current = snapshot.navigation
      ? `route:${snapshot.navigation.id}`
      : locationKey;
  const bootstrapStarted = React.useRef(false);
  if (snapshot.navigation) bootstrapStarted.current = true;
  const initialOwnership = React.useRef(false);
  const currentLocation = React.useRef(locationKey);
  currentLocation.current = locationKey;
  const [inspectedLocation, setInspectedLocation] = React.useState("");
  const activeId = React.useRef(active?.id);
  activeId.current = active?.id;
  React.useEffect(() => onOperationError(() => setOperationFailed(true)), []);
  React.useEffect(() => {
    if (active) {
      localStorage.setItem(selectionKey, active.id);
    }
  }, [active?.id, selectionKey]);
  React.useEffect(() => {
    if (
      snapshot.navigation?.contextKey &&
      navigation.current.acceptsRoute(snapshot.navigation.id)
    )
      setSelected(snapshot.navigation.contextKey);
  }, [snapshot.navigation?.id, snapshot.navigation?.contextKey]);

  const openAssistant = React.useCallback(
    async (
      id: string,
      fresh = false,
      ensureSession = false,
    ): Promise<boolean> => {
      const attempt = navigation.current.begin(undefined, id);
      bootstrapStarted.current = true;
      setDraftRequest(undefined);
      setSelected(id);
      setOpening(true);
      setOpenFailed(false);
      setWorkspaceFailed(false);
      try {
        const history = fresh
          ? []
          : unwrapHostResult(await client.assistants.conversations(id));
        if (api.signal.aborted || !navigation.current.isCurrent(attempt))
          return false;
        if (
          !ensureSession &&
          (fresh || !history.some((item) => !item.archived))
        ) {
          setDraftRequest({ id });
          return true;
        }
        const conversation = await assistants.open(id);
        if (conversation.assistant?.id !== id)
          throw new Error(
            "The assistant chat is unavailable. Reopen the assistant and try again.",
          );
        const target = {
          projectId: conversation.projectId,
          sessionId: conversation.id,
        };
        if (
          api.signal.aborted ||
          !navigation.current.setTarget(attempt, target)
        )
          return false;
        await api.openConversation(conversation.id);
        if (navigation.current.isCurrent(attempt) && !api.signal.aborted) {
          setOwnership({
            location: target,
            identity: conversation.assistant,
          });
          return true;
        }
        return false;
      } catch (cause) {
        if (navigation.current.isCurrent(attempt) && !api.signal.aborted) {
          setOpenFailed(true);
          reportOperationError(cause);
        }
        return false;
      } finally {
        if (navigation.current.finish(attempt) && !api.signal.aborted)
          setOpening(false);
      }
    },
    [assistants.open, api],
  );
  React.useEffect(() => {
    let alive = true;
    const version = navigation.current.version;
    const location = {
      projectId: snapshot.projectId,
      sessionId: snapshot.sessionId,
    };
    if (
      assistantNavigationPending(snapshot) ||
      (snapshot.navigation &&
        !navigation.current.acceptsRoute(snapshot.navigation.id))
    ) {
      setOpening(true);
      return;
    }
    if (!location.sessionId) {
      setOwnership({ location, identity: null });
      setInspectedLocation(locationKey);
      initialOwnership.current = true;
      return;
    }
    void client.conversations
      .ownership(location.sessionId as SessionId)
      .then(unwrapHostResult)
      .then((identity) => {
        if (
          !alive ||
          api.signal.aborted ||
          currentLocation.current !== locationKey ||
          navigation.current.version !== version
        )
          return;
        setOwnership({ location, identity });
        setInspectedLocation(locationKey);
        initialOwnership.current = true;
        setOpening(false);
        if (identity) {
          bootstrapStarted.current = true;
          setSelected(identity.id);
        }
      })
      .catch((cause) => {
        if (
          !alive ||
          api.signal.aborted ||
          currentLocation.current !== locationKey ||
          navigation.current.version !== version
        )
          return;
        bootstrapStarted.current = true;
        initialOwnership.current = true;
        setInspectedLocation(locationKey);
        setOwnership(undefined);
        setOpening(false);
        setOpenFailed(true);
        reportOperationError(cause);
      });
    return () => {
      alive = false;
    };
  }, [
    api,
    locationKey,
    snapshot.context?.key,
    snapshot.navigation?.id,
    snapshot.navigation?.contextKey,
  ]);
  React.useEffect(() => {
    if (
      !bootstrapStarted.current &&
      initialOwnership.current &&
      inspectedLocation === locationKey &&
      !assistants.loading &&
      active
    )
      void openAssistant(active.id);
  }, [
    active?.id,
    assistants.loading,
    inspectedLocation,
    locationKey,
    openAssistant,
  ]);
  React.useEffect(() => {
    if (
      !assistants.loading &&
      selected &&
      active?.id !== selected &&
      active &&
      !navigation.current.opening &&
      !navigation.current.pending &&
      !assistantNavigationPending(snapshot)
    )
      void openAssistant(active.id);
  }, [
    active?.id,
    selected,
    assistants.loading,
    locationKey,
    snapshot.context?.key,
    snapshot.navigation?.id,
    openAssistant,
  ]);
  React.useEffect(
    () => () => {
      navigation.current.cancel();
    },
    [api],
  );

  const unownedConversation = Boolean(
    snapshot.sessionId &&
      ownership?.identity === null &&
      conversationLocationKey(ownership.location) === locationKey,
  );
  const contextAssistant =
    unownedConversation && !navigation.current.opening ? undefined : active;
  const openHistory = React.useCallback(
    async (id: string) => {
      const attempt = navigation.current.begin(
        {
          projectId: snapshot.projectId,
          sessionId: id,
        },
        activeId.current,
      );
      bootstrapStarted.current = true;
      setOpening(true);
      setOpenFailed(false);
      try {
        await api.openConversation(id);
      } catch (cause) {
        if (!api.signal.aborted && navigation.current.isCurrent(attempt)) {
          setOpenFailed(true);
          reportOperationError(cause);
        }
      } finally {
        if (!api.signal.aborted && navigation.current.finish(attempt))
          setOpening(false);
      }
    },
    [api, snapshot.projectId],
  );
  const controls = useAssistantControls({
    assistants,
    active,
    profiles: snapshot.models,
    projectId: snapshot.projectId,
    sessionId: snapshot.sessionId as SessionId | undefined,
    onCreated: (created) => {
      void openAssistant(created.id);
    },
    onOpenConversation: (conversation) => openHistory(conversation.id),
    onOpenWorkspace: () => {
      controls.closeProfile();
      setOverviewOpen(false);
      setWorkspaceFailed(false);
      void (async () => {
        if (!active) return;
        if (
          !assistantConversationReady(snapshot, ownership, active.executor) &&
          !(await openAssistant(active.id, false, true))
        )
          return;
        await api.openFile(".");
      })().catch((cause) => {
        if (!api.signal.aborted) {
          setWorkspaceFailed(true);
          reportOperationError(cause);
        }
      });
    },
    overviewOpen,
    onToggleOverview: () => setOverviewOpen((value) => !value),
  });
  const newConversation = React.useCallback(async () => {
    controls.closeProfile();
    setOverviewOpen(false);
    if (activeId.current) await openAssistant(activeId.current, true);
  }, [openAssistant, controls.closeProfile]);
  React.useEffect(() => {
    if (contextAssistant)
      api.setContext({
        key: contextAssistant.id,
        executor: contextAssistant.executor,
        defaultSelection: contextAssistant.selection,
        newConversation,
        createConversation: async () => {
          const conversation = await assistants.open(contextAssistant.id, {
            fresh: true,
          });
          return conversation.id;
        },
      });
    else if (unownedConversation || !assistants.loading) api.setContext(null);
  }, [
    api,
    contextAssistant?.id,
    contextAssistant?.executor,
    contextAssistant?.selection,
    newConversation,
    unownedConversation,
    assistants.loading,
  ]);
  React.useEffect(() => {
    if (draftRequest && snapshot.context?.key === draftRequest.id) {
      api.newDraft();
      setDraftRequest(undefined);
    }
  }, [api, draftRequest, snapshot.context?.key]);
  React.useEffect(() => () => api.setContext(null), [api]);
  React.useEffect(() => {
    if (
      externalLocation.current === locationKey ||
      externalLocation.current === `route:${snapshot.navigation?.id}`
    ) {
      externalLocation.current = undefined;
      controls.closeProfile();
      setOverviewOpen(false);
      setOpening(false);
    }
  }, [locationKey, snapshot.navigation?.id]);
  React.useEffect(() => {
    if (pendingProfile === active?.id) {
      controls.openProfile("general");
      setPendingProfile(undefined);
    }
  }, [pendingProfile, active?.id]);
  const home = snapshot.view === "conversation";
  // Each mode-owned region keeps its translations inside the shared shell.
  const ownContent = (content: React.ReactNode) => (
    <I18nextProvider i18n={i18n}>{content}</I18nextProvider>
  );
  return renderLayout({
    sidebar: ownContent(
      <AssistantList
        items={assistants.items.map((item) => ({
          id: item.id,
          name: item.name,
          avatar: (
            <AssistantAvatar
              identity={item.id}
              avatar={item.avatar}
              size={24}
            />
          ),
        }))}
        activeId={active?.id}
        onSelect={(id) => {
          controls.closeProfile();
          void openAssistant(id);
        }}
        onCreate={controls.openCreate}
        onNewConversation={(id) => {
          controls.closeProfile();
          if (active?.id === id) void openAssistant(id, true);
          else {
            setSelected(id);
            void openAssistant(id, true);
          }
        }}
        onOpenProfile={(id) => {
          if (id === active?.id) controls.openProfile("general");
          else {
            setPendingProfile(id);
            void openAssistant(id);
          }
        }}
        conversations={controls.history}
        activeConversationId={snapshot.sessionId}
        conversationsLoading={controls.historyLoading}
        conversationsError={
          controls.historyFailed ? t("historyFailed") : undefined
        }
        onRetryConversations={() => {
          void controls.refreshHistory();
        }}
        onSelectConversation={(id) => {
          controls.closeProfile();
          void openHistory(id);
        }}
        busy={assistants.busy || opening}
        loading={assistants.loading}
        error={assistants.loadError ? t("loadFailed") : undefined}
        onRetry={() => {
          void assistants.refresh().catch(() => {});
        }}
        labels={{
          title: t("assistants"),
          create: t("create"),
          empty: t("empty"),
          loading: t("loading"),
          retry: t("retry"),
          profile: t("profile"),
          newConversation: t("newChat"),
          conversations: t("history"),
          emptyConversations: t("noHistory"),
          showMore: t("showMoreChats"),
          showLess: t("showFewerChats"),
        }}
      />,
    ),
    main: ownContent(
      <div className="assistant-plugin-content">
        <div
          className="assistant-plugin-chat"
          hidden={home && controls.profileOpen}
        >
          {renderNativeConversation({
            title: active?.name,
            icon: (
              <AssistantAvatar
                identity={active?.id}
                avatar={active?.avatar}
                size={22}
              />
            ),
            welcomeIcon: (
              <AssistantAvatar
                identity={active?.id}
                avatar={active?.avatar}
                size={56}
              />
            ),
            headerActions: controls.header,
            welcomeTitle: null,
            executor: contextAssistant?.executor,
            defaultSelection: contextAssistant?.selection,
            hidden: home && controls.profileOpen,
            pending:
              opening ||
              !active ||
              (snapshot.sessionId
                ? !assistantConversationReady(
                    snapshot,
                    ownership,
                    active.executor,
                  )
                : snapshot.context?.key !== active.id ||
                  assistantNavigationPending(snapshot)),
            showProjectSelector: false,
            showSourceBadge: false,
            showMetrics: false,
            showWelcomeContributions: false,
            className: "assistant-plugin-native",
          })}
          {home && active && overviewOpen && !controls.profileOpen && (
            <div className="assistant-plugin-overview">{controls.overview}</div>
          )}
        </div>
        {home && controls.profile}
        {openFailed && (
          <DialogNotice>
            {t("openFailed")}{" "}
            <Button
              variant="quiet"
              onClick={() => {
                if (active) void openAssistant(active.id);
              }}
            >
              {t("retry")}
            </Button>
          </DialogNotice>
        )}
        {workspaceFailed && (
          <DialogNotice>
            {t("workspaceUnavailable")}{" "}
            <Button
              variant="quiet"
              onClick={() => {
                void api
                  .openFile(".")
                  .then(() => setWorkspaceFailed(false))
                  .catch(reportOperationError);
              }}
            >
              {t("retry")}
            </Button>
          </DialogNotice>
        )}
        {operationFailed && !openFailed && !workspaceFailed && (
          <DialogNotice>
            {t("openFailed")}{" "}
            <Button variant="quiet" onClick={() => setOperationFailed(false)}>
              {t("close")}
            </Button>
          </DialogNotice>
        )}
        {controls.dialogs}
      </div>,
    ),
  });
}
