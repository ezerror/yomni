import { SidebarSection } from "./SidebarSection";
import { useSidebarLayout } from "./sidebar-preferences";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  AnimatedSidebarHeader,
  Tooltip,
} from "@anypal/ui";
import { MessageSquarePlus, Search } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { ConversationActivityProvider } from "../features/conversations/useConversationActivity";
import { NotificationEntry } from "../features/notifications/NotificationEntry";
import { PluginSidebarFooterMount } from "../features/plugin-ui/PluginUiPositionSlots";
import { PalBrand } from "./PalBrand";
import {
  ConversationList,
  type ConversationListProps,
} from "../features/conversations/ConversationList";
import "./sidebar.css";
interface Props extends ConversationListProps {
  readonly contributionsEnabled?: boolean;
  readonly newLabel?: string | undefined;
  readonly modeControl?: React.ReactNode;
  readonly content?: React.ReactNode;
  readonly projectId: string;
  readonly sessionId: string;
  readonly showNotifications?: boolean;
  readonly navigation?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly onAttention: (id: import("@anypal/contracts").SessionId) => void;
  readonly projects: React.ReactNode;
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
  contributionsEnabled = true,
  newLabel,
  modeControl,
  content,
  projectId,
  sessionId,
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
      <AnimatedSidebar className="app-sidebar">
        <AnimatedSidebarContent>
          <AnimatedSidebarHeader>
            <span className="app-sidebar-brand">
              {modeControl ?? <PalBrand />}
            </span>
            {showNotifications && <NotificationEntry anchored />}
            <Tooltip
              content={t("navigation.searchConversations") + " (Ctrl K)"}
            >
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
              newLabel ??
              (newProjectLabel
                ? t("navigation.newInProject", { project: newProjectLabel })
                : t("conversation.new"))
            }
          >
            <button
              type="button"
              className="app-sidebar-new"
              disabled={busy}
              onClick={onNew}
            >
              <MessageSquarePlus size={15} />
              {newLabel ?? t("conversation.new")}
            </button>
          </Tooltip>
          {navigation}
          <div className="app-sidebar-work-scroll">
            {content ?? (
              <>
                {personal.length > 0 && (
                  <SidebarSection id="pinned">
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
                  </SidebarSection>
                )}
                {layout === "projects" && projects}
                <SidebarSection id="recent">
                  <ConversationList
                    {...shared}
                    flat
                    scopeLabel={t("navigation.recentWork")}
                    scrollActive={
                      items.find((item) => item.id === activeId)?.projectId ===
                      "independent"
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
                          item.projectId === "independent"),
                    )}
                    archived={false}
                    onArchiveView={() => {}}
                  />
                </SidebarSection>
              </>
            )}
          </div>
          {contributionsEnabled && (
            <div
              className="app-sidebar-plugin-above-footer"
              data-plugin-sidebar-above-footer
            />
          )}
          <div className="app-sidebar-bottom-row">
            {footer}
            {contributionsEnabled && (
              <PluginSidebarFooterMount
                projectId={projectId}
                sessionId={sessionId}
                openConversation={async (id) => {
                  if (!items.some((item) => item.id === id)) return false;
                  onSelect(id as import("@anypal/contracts").SessionId);
                  return true;
                }}
              />
            )}
            {contributionsEnabled && (
              <div
                className="app-sidebar-plugin-footer"
                data-plugin-sidebar-footer
              />
            )}
          </div>
        </AnimatedSidebarContent>
      </AnimatedSidebar>
    </ConversationActivityProvider>
  );
}
