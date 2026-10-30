import * as React from "react";
import type { PluginWorkspaceModeProps, SessionId } from "@anypal/contracts";
import { Button, ChatApp, DialogNotice } from "@anypal/ui";
import { Bot } from "@anypal/ui/icons";
import { I18nextProvider, useTranslation } from "react-i18next";
import { AssistantList } from "./assistant-components";
import { configureClient } from "./client";
import { i18n } from "./i18n";
import { onOperationError, reportOperationError } from "./operation-errors";
import { useAssistantControls } from "./AssistantControls";
import { useAssistants } from "./useAssistants";
import "./assistant-i18n";
import assistantCss from "./assistants.css";
import controlsCss from "./assistant-controls.css";
import memoryCss from "./assistant-memory.css";
import modeCss from "./mode.css";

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
  modeSwitcher,
  accountFooter,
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
  const [openFailed, setOpenFailed] = React.useState(false);
  const [openedAssistantId, setOpenedAssistantId] = React.useState<string>();
  const [pendingProfile, setPendingProfile] = React.useState<string>();
  const [overviewOpen, setOverviewOpen] = React.useState(false);
  const [operationFailed, setOperationFailed] = React.useState(false);
  const [workspaceFailed, setWorkspaceFailed] = React.useState(false);
  const navigationVersion = React.useRef(0);
  const openingTarget = React.useRef<string | undefined>(undefined);
  const activeId = React.useRef(active?.id);
  activeId.current = active?.id;
  React.useEffect(() => onOperationError(() => setOperationFailed(true)), []);
  React.useEffect(() => {
    if (active) {
      localStorage.setItem(selectionKey, active.id);
      setSelected(active.id);
    }
  }, [active?.id, selectionKey]);

  const openAssistant = React.useCallback(
    async (id: string, fresh = false) => {
      const version = ++navigationVersion.current;
      openingTarget.current = id;
      setSelected(id);
      setOpening(true);
      setOpenFailed(false);
      setWorkspaceFailed(false);
      try {
        const conversation = await assistants.open(id, { fresh });
        if (version !== navigationVersion.current || api.signal.aborted) return;
        await api.openConversation(conversation.id);
        if (version === navigationVersion.current && !api.signal.aborted)
          setOpenedAssistantId(id);
      } catch (cause) {
        if (version === navigationVersion.current && !api.signal.aborted) {
          setOpenFailed(true);
          reportOperationError(cause);
        }
      } finally {
        if (version === navigationVersion.current && !api.signal.aborted)
          setOpening(false);
      }
    },
    [assistants.open, api],
  );
  React.useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive && active?.id && openingTarget.current !== active.id)
        void openAssistant(active.id);
    });
    return () => {
      alive = false;
    };
  }, [active?.id, openAssistant]);
  React.useEffect(
    () => () => {
      navigationVersion.current++;
      openingTarget.current = undefined;
    },
    [api],
  );

  const newConversation = React.useCallback(async () => {
    if (activeId.current) await openAssistant(activeId.current, true);
  }, [openAssistant]);
  React.useEffect(() => {
    if (active)
      api.setContext({
        key: active.id,
        executor: active.executor,
        defaultSelection: active.selection,
        newConversation,
      });
    else api.setContext(null);
  }, [api, active?.id, active?.executor, active?.selection, newConversation]);
  React.useEffect(() => () => api.setContext(null), [api]);

  const openHistory = React.useCallback(
    async (id: string) => {
      setOpening(true);
      setOpenFailed(false);
      try {
        await api.openConversation(id);
      } catch (cause) {
        if (!api.signal.aborted) {
          setOpenFailed(true);
          reportOperationError(cause);
        }
      } finally {
        if (!api.signal.aborted) setOpening(false);
      }
    },
    [api],
  );
  const controls = useAssistantControls({
    assistants,
    active,
    profiles: snapshot.models,
    projectId: snapshot.projectId,
    sessionId: snapshot.sessionId as SessionId | undefined,
    onCreated: (created) => setSelected(created.id),
    onOpenConversation: (conversation) => openHistory(conversation.id),
    onOpenWorkspace: () => {
      controls.closeProfile();
      setOverviewOpen(false);
      setWorkspaceFailed(false);
      void (async () => {
        if (!active) return;
        if (
          snapshot.context?.key !== active.id ||
          openedAssistantId !== active.id ||
          !snapshot.sessionId
        )
          await openAssistant(active.id);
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
  React.useEffect(() => {
    if (pendingProfile === active?.id) {
      controls.openProfile("general");
      setPendingProfile(undefined);
    }
  }, [pendingProfile, active?.id]);
  const home = snapshot.view === "conversation";
  return (
    <div className="assistant-plugin-layout">
      <ChatApp
        sidebarWidth={260}
        className="assistant-plugin-shell"
        sidebar={
          <aside className="assistant-plugin-sidebar">
            <div className="assistant-plugin-mode-switch">{modeSwitcher}</div>
            <div className="assistant-plugin-contacts">
              <AssistantList
                items={assistants.items.map((item) => ({
                  id: item.id,
                  name: item.name,
                  description: item.prompt.trim().split(/\r?\n/)[0] ?? "",
                }))}
                activeId={active?.id}
                onSelect={(id) => {
                  controls.closeProfile();
                  setSelected(id);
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
                    setSelected(id);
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
              />
            </div>
            {accountFooter}
          </aside>
        }
      >
        <div className="assistant-plugin-content">
          <div
            className="assistant-plugin-chat"
            hidden={home && controls.profileOpen}
          >
            {renderNativeConversation({
              title: active?.name,
              icon: <Bot size={15} />,
              welcomeIcon: <Bot size={24} />,
              headerActions: controls.header,
              welcomeActions: controls.welcomeActions,
              executor: active?.executor,
              defaultSelection: active?.selection,
              hidden: home && controls.profileOpen,
              pending:
                opening ||
                !active ||
                snapshot.context?.key !== active.id ||
                openedAssistantId !== active.id ||
                !snapshot.sessionId,
              showProjectSelector: false,
              showSourceBadge: false,
              showMetrics: false,
              showWelcomeContributions: false,
              className: "assistant-plugin-native",
            })}
            {home && active && overviewOpen && !controls.profileOpen && (
              <div className="assistant-plugin-overview">
                {controls.overview}
              </div>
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
        </div>
      </ChatApp>
    </div>
  );
}
