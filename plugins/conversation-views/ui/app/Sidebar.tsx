import {
  ApplicationPlatformProvider,
  useApplicationPlatform,
} from "@anypal/plugin-sdk/application-react-context";
import { useSidebarLayout } from "./sidebar-preferences";
import { domainProjectId } from "./project-scope";
import { AnimatedSidebarHeader } from "@anypal/ui/animated-sidebar";
import { Button } from "@anypal/ui/primitives";
import { Tooltip } from "@anypal/ui/tooltip";
import { MessageSquarePlus, Search } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { ConversationActivityProvider } from "../features/conversations/useConversationActivity";
import { ApplicationContribution } from "@anypal/ui-runtime";
import { conversationStatusIds } from "../features/conversations/conversation-status";
import { useBackgroundTasks } from "../features/conversations/BackgroundTasks";
import { useConversationActivity } from "../features/conversations/useConversationActivity";
import { useConversationUnread } from "../features/conversations/conversation-read-state";
const NotificationEntry = (props: Record<string, unknown>) => (
  <ApplicationContribution
    slot="pal.app-conversations.notification-entry"
    context={{}}
    ownerProps={props}
  />
);
import { PluginSidebarFooterMount } from "@anypal/ui-runtime";
import { PalBrand } from "./PalBrand";
import {
  ConversationList,
  type ConversationListProps,
} from "../features/conversations/ConversationList";
import "./sidebar.css";
export interface SidebarProjectPresentation {
  readonly layout: string;
  readonly onLayout: (value: string) => void;
  readonly before: React.ReactNode;
  readonly after: React.ReactNode;
}
interface Props extends ConversationListProps {
  readonly modeControl?: React.ReactNode;
  readonly projectId: string;
  readonly sessionId: string;
  readonly notificationClientId: string;
  readonly showNotifications?: boolean;
  readonly navigation?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly onAttention: (id: import("@anypal/contracts").SessionId) => void;
  readonly projects: (
    statusIds: readonly string[],
    presentation: SidebarProjectPresentation,
  ) => React.ReactNode;
  readonly settingsOpen: boolean;
  readonly onNew: () => void;
  readonly newProjectLabel?: string | undefined;
  readonly onNewIndependent: () => void;
  readonly onSearch: () => void;
  readonly onSettings: () => void;
  readonly busy: boolean;
  readonly onCollapse: () => void;
}
export function Sidebar({
  modeControl,
  projectId,
  sessionId,
  notificationClientId,
  showNotifications = true,
  navigation,
  footer,
  onAttention,
  resetKey,
  projects,
  projectLabels,
  items,
  activeId,
  settingsOpen,
  onNew,
  newProjectLabel,
  onNewIndependent,
  onSearch,
  onSelect,
  archived,
  onArchiveView,
  onUpdate,
  onDelete,
  busy,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  const platform = useApplicationPlatform();
  const [layout, setLayout] = useSidebarLayout();
  const [showProjectChats, setShowProjectChats] = useState(
    () => localStorage.getItem("pal.sidebar.recent-projects") !== "false",
  );
  const personal = items.filter(
    (item) =>
      item.pinned &&
      item.pinScope !== "project" &&
      !item.archived &&
      !item.hidden &&
      !item.deletedAt,
  );
  const shared = {
    allItems: items,
    projectLabels,
    activeId: settingsOpen ? undefined : activeId,
    onSelect,
    onAttention,
    onUpdate,
    onDelete,
  };
  return (
    <ConversationActivityProvider>
      <AnimatedSidebarHeader>
        <span className="app-sidebar-brand">{modeControl ?? <PalBrand />}</span>
        {showNotifications && (
          <NotificationEntry anchored clientId={notificationClientId} />
        )}
        <Tooltip content={t("navigation.searchConversations") + " (Ctrl K)"}>
          <button
            type="button"
            className="app-sidebar-header-action"
            aria-label={t("navigation.searchConversations")}
            onClick={onSearch}
          >
            <Search size={15} />
          </button>
        </Tooltip>
      </AnimatedSidebarHeader>
      <Tooltip
        content={
          newProjectLabel
            ? t("navigation.newInProject", { project: newProjectLabel })
            : t("conversation.new")
        }
      >
        <Button
          type="button"
          variant="quiet"
          className="app-sidebar-new"
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onNew();
          }}
        >
          <MessageSquarePlus size={15} />
          {t("conversation.new")}
        </Button>
      </Tooltip>
      {navigation}
      <div className="app-sidebar-work-scroll">
        <ProjectSections
          render={(statusIds) =>
            projects(statusIds, {
              layout,
              onLayout: setLayout,
              before:
                personal.length > 0 ? (
                  <ApplicationPlatformProvider platform={platform}>
                    {personal.length > 0 && (
                      <>
                        <ConversationList
                          {...shared}
                          flat
                          initialLimit={8}
                          scopeLabel={t("conversations.pinned")}
                          scopeKey="personal"
                          items={personal}
                          archived={false}
                          onArchiveView={() => {}}
                        />
                      </>
                    )}
                  </ApplicationPlatformProvider>
                ) : null,
              after: (
                <ApplicationPlatformProvider platform={platform}>
                  <>
                    <ConversationList
                      {...shared}
                      flat
                      scopeLabel={t("navigation.recentWork")}
                      scrollActive={
                        items.find((item) => item.id === activeId)
                          ?.projectId === "independent"
                      }
                      onNew={onNewIndependent}
                      layout={layout}
                      onLayout={setLayout}
                      showProjectChats={showProjectChats}
                      onShowProjectChats={
                        layout === "projects"
                          ? () =>
                              setShowProjectChats((value) => {
                                localStorage.setItem(
                                  "pal.sidebar.recent-projects",
                                  String(!value),
                                );
                                return !value;
                              })
                          : undefined
                      }
                      scopeKey="recent-work"
                      resetKey={resetKey}
                      items={items.filter(
                        (item) =>
                          !(
                            item.pinned &&
                            item.pinScope !== "project" &&
                            !item.archived &&
                            !item.hidden
                          ) &&
                          (layout === "merged" ||
                            showProjectChats ||
                            !item.projectId),
                      )}
                      archived={false}
                      onArchiveView={() => {}}
                    />
                  </>
                </ApplicationPlatformProvider>
              ),
            })
          }
        />
      </div>
      <div
        className="app-sidebar-plugin-above-footer"
        data-plugin-sidebar-above-footer
      />
      <div className="app-sidebar-bottom-row">
        {footer}
        <PluginSidebarFooterMount
          projectId={projectId}
          resolveProjectId={domainProjectId}
          sessionId={sessionId}
          openConversation={async (id) => {
            if (!items.some((item) => item.id === id)) return false;
            onSelect(id as import("@anypal/contracts").SessionId);
            return true;
          }}
        />
        <div className="app-sidebar-plugin-footer" data-plugin-sidebar-footer />
      </div>
    </ConversationActivityProvider>
  );
}

function ProjectSections({
  render,
}: {
  render: (statusIds: readonly string[]) => React.ReactNode;
}) {
  const unread = useConversationUnread();
  const activity = useConversationActivity();
  const background = useBackgroundTasks();
  return (
    <>
      {render([
        ...conversationStatusIds(
          unread,
          activity,
          background.tasks,
          background.failures,
        ),
      ])}
    </>
  );
}
