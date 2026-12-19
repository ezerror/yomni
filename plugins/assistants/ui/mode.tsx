import {
  Archive,
  Plus,
  ListChecks,
  Bot,
  Brain,
  Folder,
  Trash2,
  MessageSquarePlus,
  IdCard,
  Users,
} from "@yomni/ui/icons";
import { AssistantConversations } from "./AssistantConversations";
import type { AssistantSummary } from "../shared/types";
import * as React from "react";
import {
  unwrapHostResult,
  type PluginWorkspaceModeProps,
  type SessionId,
} from "@yomni/contracts";
import {
  Button,
  Dialog,
  DialogNotice,
  Menu,
  IconButton,
  Tooltip,
  type MenuItem,
} from "@yomni/ui";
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
import { GroupChatPanel, GroupChatSidebar } from "./GroupChat";
import { useGroupChats } from "./useGroupChats";
import "./assistant-i18n";
import assistantCss from "./assistants.css";
import controlsCss from "./assistant-controls.css";
import memoryCss from "./assistant-memory.css";
import modeCss from "./mode.css";
import groupCss from "./group-chat.css";
import markdownCss from "@yomni/ui/markdown.css";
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
      <style>
        {assistantCss +
          controlsCss +
          memoryCss +
          modeCss +
          markdownCss +
          groupCss}
      </style>
      <I18nextProvider i18n={i18n}>
        <AssistantWorkspace {...props} />
      </I18nextProvider>
    </>
  );
}

type SectionAction =
  | { type: "create" }
  | {
      type:
        | "open"
        | "new"
        | "group"
        | "history"
        | "workspace"
        | "general"
        | "memory"
        | "remove";
      id: string;
    };

function AssistantWorkspace({
  section,
  api,
  snapshot,
  renderLayout,
  renderNativeConversation,
  renderConversationList,
}: PluginWorkspaceModeProps<React.ReactNode>) {
  const { t } = useTranslation("assistants");
  const visible = section?.active ?? true;
  const assistants = useAssistants({ signal: api.signal });
  const pending = React.useRef<SectionAction | undefined>(undefined);
  const [groupView, setGroupView] = React.useState<string>();
  const [groupWorkspace, setGroupWorkspace] = React.useState<string>();
  const group = useGroupChats(api, groupView);
  const selectionKey = `yomni.app-assistants:selected:${snapshot.accountKey}`;
  const [selected, setSelected] = React.useState(
    () => localStorage.getItem(selectionKey) ?? "",
  );
  const active =
    assistants.items.find((item) => item.id === selected) ??
    assistants.items[0];
  const draftKey = `yomni.assistants.drafts:${snapshot.accountKey}`;
  const draftAssistants = React.useRef<Set<string>>(new Set());
  const draftsLoaded = React.useRef(false);
  if (!draftsLoaded.current) {
    draftsLoaded.current = true;
    try {
      draftAssistants.current = new Set(
        JSON.parse(localStorage.getItem(draftKey) ?? "[]"),
      );
    } catch {
      /* Start with no saved draft locations. */
    }
  }
  const [opening, setOpening] = React.useState(false);
  const [draftRequest, setDraftRequest] = React.useState<{
    id: string;
    preserveInput?: boolean;
  }>();
  const [openFailed, setOpenFailed] = React.useState(false);
  const [ownership, setOwnership] =
    React.useState<AssistantConversationOwnership>();
  const [pendingProfile, setPendingProfile] = React.useState<{
    id: string;
    section: "general" | "memory";
  }>();
  const [overviewOpen, setOverviewOpen] = React.useState(false);
  const [management, setManagement] = React.useState<{
    id: string;
    action: "archive" | "select" | "active";
    key: number;
  }>();
  const [removing, setRemoving] = React.useState<AssistantSummary>();
  const [removeBusy, setRemoveBusy] = React.useState(false);
  const [removeFailed, setRemoveFailed] = React.useState(false);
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
    const route = snapshot.navigation;
    if (!route?.contextKey || !navigation.current.acceptsRoute(route.id))
      return;
    if (route.contextKey.startsWith("group:"))
      setGroupView(route.contextKey.slice("group:".length));
    else {
      setGroupView(undefined);
      setSelected(route.contextKey);
    }
  }, [snapshot.navigation?.id, snapshot.navigation?.contextKey]);

  const openAssistant = React.useCallback(
    async (
      id: string,
      fresh = false,
      ensureSession = false,
    ): Promise<boolean> => {
      const restoreDraft =
        !fresh && !ensureSession && draftAssistants.current.has(id);
      const attempt = navigation.current.begin(undefined, id);
      bootstrapStarted.current = true;
      setGroupView(undefined);
      setGroupWorkspace(undefined);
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
          (fresh || restoreDraft || !history.some((item) => !item.archived))
        ) {
          draftAssistants.current.add(id);
          localStorage.setItem(
            draftKey,
            JSON.stringify([...draftAssistants.current]),
          );
          setDraftRequest({ id, preserveInput: restoreDraft });
          return true;
        }
        const conversation = await assistants.open(id);
        if (conversation.assistant?.id !== id)
          throw new Error(
            "The companion chat is unavailable. Reopen the companion and try again.",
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
    if (!visible) {
      navigation.current.cancel();
      setOpening(false);
      setDraftRequest(undefined);
      setGroupView(undefined);
      setGroupWorkspace(undefined);
      setOwnership(undefined);
      setPendingProfile(undefined);
      setOverviewOpen(false);
      return;
    }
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
      visible &&
      !bootstrapStarted.current &&
      groupView === undefined &&
      initialOwnership.current &&
      inspectedLocation === locationKey &&
      !assistants.loading &&
      active
    )
      void openAssistant(active.id);
  }, [
    active?.id,
    groupView,
    assistants.loading,
    inspectedLocation,
    locationKey,
    openAssistant,
  ]);
  React.useEffect(() => {
    if (
      visible &&
      !assistants.loading &&
      groupView === undefined &&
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
    groupView,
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
      setGroupView(undefined);
      setGroupWorkspace(undefined);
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
      if (active) void openWorkspace(active.id);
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
    if (!visible) return;
    if (groupView !== undefined)
      api.setContext({
        key: `group:${groupView}`,
        newConversation: () => setGroupView(""),
      });
    else if (contextAssistant)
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
    groupView,
    contextAssistant?.id,
    contextAssistant?.executor,
    contextAssistant?.selection,
    newConversation,
    unownedConversation,
    assistants.loading,
  ]);
  React.useEffect(() => {
    if (visible && draftRequest && snapshot.context?.key === draftRequest.id) {
      api.newDraft({ preserveInput: draftRequest.preserveInput ?? false });
      setDraftRequest(undefined);
    }
  }, [api, draftRequest, snapshot.context?.key]);
  React.useEffect(() => {
    if (visible) return () => api.setContext(null);
    controls.closeProfile();
  }, [api, visible]);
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
    if (visible && pendingProfile && pendingProfile.id === active?.id) {
      controls.openProfile(pendingProfile.section);
      setPendingProfile(undefined);
    }
  }, [pendingProfile, active?.id]);
  async function openWorkspace(id: string) {
    controls.closeProfile();
    setOverviewOpen(false);
    setWorkspaceFailed(false);
    try {
      if (
        id !== active?.id ||
        !assistantConversationReady(snapshot, ownership, active.executor)
      ) {
        if (!(await openAssistant(id, false, true))) return;
      }
      await api.openFile(".");
    } catch (cause) {
      if (!api.signal.aborted) {
        setWorkspaceFailed(true);
        reportOperationError(cause);
      }
    }
  }
  function profile(id: string, section: "general" | "memory") {
    if (id === active?.id) controls.openProfile(section);
    else {
      setPendingProfile({ id, section });
      void openAssistant(id);
    }
  }
  function manage(id: string, action: "archive" | "select" | "active") {
    setManagement((previous) => ({
      id,
      action,
      key: (previous?.key ?? 0) + 1,
    }));
  }
  function dispatch(action: SectionAction) {
    if (!visible) {
      if (action.type === "history") {
        void api.openConversation(action.id).catch((error) => {
          if (!api.signal.aborted) reportOperationError(error);
        });
        return;
      }
      pending.current = action;
      bootstrapStarted.current = true;
      section?.activate();
      return;
    }
    if (snapshot.view !== "conversation") section?.activate();
    switch (action.type) {
      case "create":
        controls.openCreate();
        break;
      case "group":
        selectGroup(action.id);
        break;
      case "general":
      case "memory":
        profile(action.id, action.type);
        break;
      case "workspace":
        void openWorkspace(action.id);
        break;
      case "remove":
        setRemoveFailed(false);
        setRemoving(assistants.items.find((item) => item.id === action.id));
        break;
      case "history":
        controls.closeProfile();
        void openHistory(action.id);
        break;
      case "new":
        manage(action.id, "active");
        controls.closeProfile();
        void openAssistant(action.id, true);
        break;
      case "open":
        controls.closeProfile();
        if (
          groupView !== undefined ||
          openFailed ||
          contextAssistant?.id !== action.id ||
          !snapshot.context
        )
          void openAssistant(action.id);
        break;
    }
  }
  React.useEffect(() => {
    if (!visible || !pending.current) return;
    const action = pending.current;
    pending.current = undefined;
    if (snapshot.navigation) return;
    dispatch(action);
  }, [visible]);

  const assistantMenu = (id: string): MenuItem[] => [
    {
      label: t("newChat"),
      icon: MessageSquarePlus,
      onSelect: () => dispatch({ type: "new", id }),
    },
    {
      label: t("profileShort"),
      icon: Bot,
      onSelect: () => dispatch({ type: "general", id }),
    },
    {
      label: t("memoryShort"),
      icon: Brain,
      onSelect: () => dispatch({ type: "memory", id }),
    },
    {
      label: t("workspace"),
      icon: Folder,
      onSelect: () => dispatch({ type: "workspace", id }),
    },
    {
      label: t("activeChats"),
      icon: MessageSquarePlus,
      separatorBefore: true,
      onSelect: () => manage(id, "active"),
    },
    {
      label: t("archivedChats"),
      icon: Archive,
      separatorBefore: true,
      onSelect: () => manage(id, "archive"),
    },
    {
      label: t("selectChats"),
      icon: ListChecks,
      onSelect: () => manage(id, "select"),
    },
    {
      label: t("removeAssistant"),
      icon: Trash2,
      separatorBefore: true,
      onSelect: () => dispatch({ type: "remove", id }),
    },
  ];
  React.useEffect(() => {
    if (
      !visible ||
      !active ||
      opening ||
      draftRequest ||
      navigation.current.opening ||
      snapshot.context?.key !== active.id
    )
      return;
    if (!snapshot.sessionId) draftAssistants.current.add(active.id);
    else if (
      ownership?.identity?.id === active.id &&
      conversationLocationKey(ownership.location) === locationKey
    )
      draftAssistants.current.delete(active.id);
    else return;
    localStorage.setItem(
      draftKey,
      JSON.stringify([...draftAssistants.current]),
    );
  }, [
    active?.id,
    snapshot.sessionId,
    snapshot.context?.key,
    ownership,
    opening,
    draftRequest,
    locationKey,
    draftKey,
  ]);
  const home = visible && snapshot.view === "conversation";
  const showGroup = home && groupView !== undefined;
  const selectGroup = (id: string) => {
    controls.closeProfile();
    setOverviewOpen(false);
    setWorkspaceFailed(false);
    setGroupWorkspace(undefined);
    setGroupView(id);
  };
  const closeGroup = () => {
    setGroupView(undefined);
    setGroupWorkspace(undefined);
    if (active) void openAssistant(active.id);
  };
  const openGroupWorkspace = async (id: string) => {
    try {
      setWorkspaceFailed(false);
      const session = await client.groups.workspace(id);
      if (snapshot.sessionId !== session) await api.openConversation(session);
      setGroupWorkspace(session);
    } catch (cause) {
      if (!api.signal.aborted) {
        setWorkspaceFailed(true);
        reportOperationError(cause);
      }
    }
  };
  React.useEffect(() => {
    if (!groupWorkspace || snapshot.sessionId !== groupWorkspace) return;
    setGroupWorkspace(undefined);
    void api.openFile(".").catch((cause) => {
      if (!api.signal.aborted) {
        setWorkspaceFailed(true);
        reportOperationError(cause);
      }
    });
  }, [api, groupWorkspace, snapshot.sessionId]);
  // Each mode-owned region keeps its translations inside the shared shell.
  const ownContent = (content: React.ReactNode) => (
    <I18nextProvider i18n={i18n}>{content}</I18nextProvider>
  );
  return renderLayout({
    sidebar: ownContent(
      <>
        <AssistantList
          initiallyActive={visible}
          items={assistants.items.map((item) => ({
            id: item.id,
            name: item.name,
            avatar: (
              <AssistantAvatar
                identity={item.id}
                avatar={item.avatar}
                size={16}
              />
            ),
          }))}
          activeId={home && !showGroup ? active?.id : undefined}
          onSelect={(id) => dispatch({ type: "open", id })}
          onCreate={() => dispatch({ type: "create" })}
          onNewConversation={(id) => dispatch({ type: "new", id })}
          actions={
            <Menu
              label={t("addBotOrGroup")}
              className="workspace-section-add"
              triggerContent={<Plus size={15} />}
              items={[
                {
                  label: t("create"),
                  icon: Bot,
                  onSelect: () => dispatch({ type: "create" }),
                },
                {
                  label: t("groupNew"),
                  icon: Users,
                  onSelect: () => dispatch({ type: "group", id: "" }),
                },
              ]}
            />
          }
          groups={
            group.groups.length ? (
              <GroupChatSidebar
                groups={group.groups}
                activeId={showGroup ? (groupView ?? null) : null}
                onSelect={(id) => dispatch({ type: "group", id })}
              />
            ) : null
          }
          storageKey={`yomni.assistants.collapsed:${snapshot.accountKey}`}
          reveal={management}
          itemMenu={assistantMenu}
          renderConversations={(id) => (
            <AssistantConversations
              signal={api.signal}
              id={id}
              scopeKey={`assistant:${snapshot.accountKey}:${id}`}
              activeId={snapshot.sessionId}
              request={management?.id === id ? management : undefined}
              renderList={renderConversationList}
              onSelect={(id) => dispatch({ type: "history", id })}
              onUpdated={(sessionId, patch) => {
                if (patch.archived && snapshot.sessionId === sessionId)
                  void openAssistant(id, true);
              }}
              onRemoved={(sessionId) => {
                if (snapshot.sessionId === sessionId) {
                  manage(id, "active");
                  void openAssistant(id, true);
                }
              }}
            />
          )}
          busy={assistants.busy || opening}
          loading={assistants.loading}
          error={assistants.loadError ? t("loadFailed") : undefined}
          onRetry={() => {
            void assistants.refresh().catch(() => {});
          }}
          labels={{
            actions: t("actions"),
            title: t("botsSection"),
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
        />
      </>,
    ),
    main:
      visible &&
      ownContent(
        <div className="assistant-plugin-content">
          {showGroup &&
            (groupView === "" || group.room ? (
              <GroupChatPanel
                key={groupView}
                group={group.room ?? null}
                members={assistants.items}
                selection={snapshot.selection}
                onCreate={async (input) => {
                  const created = await client.groups.create(input);
                  setGroupView(created.id);
                }}
                onUpdate={async (input) => {
                  await client.groups.update(groupView, input);
                }}
                onDelete={async () => {
                  await client.groups.remove(groupView);
                  closeGroup();
                }}
                onSend={async (input) => {
                  await client.groups.send({
                    ...input,
                    id: groupView,
                    selection: snapshot.selection,
                  });
                }}
                onRespond={(input) =>
                  client.groups.respond({ ...input, id: groupView })
                }
                onStop={() => client.groups.stop(groupView)}
                onRetry={async (messageId) => {
                  await client.groups.retry(groupView, messageId);
                }}
                onOpenWorkspace={() => void openGroupWorkspace(groupView)}
                onBack={closeGroup}
              />
            ) : (
              <div className="assistant-plugin-empty" role="status">
                {group.failed ? (
                  <DialogNotice>
                    {t("loadFailed")}{" "}
                    <Button variant="quiet" onClick={group.retry}>
                      {t("retry")}
                    </Button>
                  </DialogNotice>
                ) : (
                  t("loading")
                )}
              </div>
            ))}
          <div
            className="assistant-plugin-chat"
            hidden={showGroup || (home && controls.profileOpen)}
          >
            {!active && !assistants.loading ? (
              <div className="assistant-plugin-empty">
                <Button onClick={controls.openCreate}>
                  <MessageSquarePlus size={15} />
                  {t("create")}
                </Button>
              </div>
            ) : (
              renderNativeConversation({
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
                headerActions: active ? (
                  <div className="assistant-controls">
                    <Tooltip content={t("team")}>
                      <IconButton
                        variant="quiet"
                        size="icon"
                        aria-label={t("team")}
                        onClick={() => {
                          setOverviewOpen(false);
                          controls.openProfile("subagents");
                        }}
                      >
                        <Users size={16} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip content={t("overview")}>
                      <IconButton
                        variant="quiet"
                        size="icon"
                        aria-label={t("overview")}
                        aria-pressed={overviewOpen}
                        onClick={() => setOverviewOpen((value) => !value)}
                      >
                        <IdCard size={16} />
                      </IconButton>
                    </Tooltip>
                  </div>
                ) : undefined,
                welcomeTitle: null,
                executor: contextAssistant?.executor,
                defaultSelection: contextAssistant?.selection,
                hidden: showGroup || (home && controls.profileOpen),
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
                showHeaderContributions: false,
                showSourceBadge: false,
                showMetrics: false,
                showWelcomeContributions: false,
                className: "assistant-plugin-native",
              })
            )}
            {home && active && overviewOpen && !controls.profileOpen && (
              <div className="assistant-plugin-overview">
                {controls.overview}
              </div>
            )}
          </div>
          {home && !showGroup && controls.profile}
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
          {removing && (
            <Dialog
              open
              title={t("removeAssistant")}
              size="compact"
              onOpenChange={(open) => {
                if (!open && !removeBusy) setRemoving(undefined);
              }}
              footer={
                <>
                  <Button
                    disabled={removeBusy}
                    onClick={() => setRemoving(undefined)}
                  >
                    {t("cancel")}
                  </Button>
                  <Button
                    loading={removeBusy}
                    disabled={removeBusy}
                    onClick={() => {
                      if (removeBusy) return;
                      const target = removing;
                      setRemoveBusy(true);
                      setRemoveFailed(false);
                      void assistants
                        .remove(target.id)
                        .then(() => {
                          setRemoving(undefined);
                          if (active?.id === target.id) {
                            controls.closeProfile();
                            api.newDraft();
                            setSelected("");
                          }
                        })
                        .catch(() => setRemoveFailed(true))
                        .finally(() => setRemoveBusy(false));
                    }}
                  >
                    {t("removeAssistant")}
                  </Button>
                </>
              }
            >
              <p>{t("removeAssistantConfirm", { name: removing.name })}</p>
              {removeFailed && (
                <DialogNotice tone="error">
                  {t("removeAssistantFailed")}
                </DialogNotice>
              )}
            </Dialog>
          )}
          {controls.dialogs}
        </div>,
      ),
  });
}
