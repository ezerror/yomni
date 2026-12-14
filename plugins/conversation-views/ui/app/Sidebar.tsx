import { useInputPreferences } from "@yomni/ui-runtime/preference-storage";
import {
  ApplicationPlatformProvider,
  useApplicationPlatform,
} from "@yomni/plugin-sdk/application-react-context";
import { useSidebarLayout } from "./sidebar-preferences";
import { domainProjectId } from "./project-scope";
import { AnimatedSidebarHeader } from "@yomni/ui/animated-sidebar";
import { Tooltip } from "@yomni/ui/tooltip";
import { Tide } from "@yomni/ui";
import { PanelLeftClose, Columns2, SquarePen, Plus, Search } from "@yomni/ui/icons";
import { YomniBrand } from "@yomni/ui/yomni-brand";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { ApplicationContribution } from "@yomni/ui-runtime";
import { conversationStatusIds } from "../features/conversations/conversation-status";
import { useBackgroundTasks } from "../features/conversations/BackgroundTasks";
import { useConversationActivity } from "../features/conversations/useConversationActivity";
import { useConversationUnread } from "../features/conversations/conversation-read-state";
import type { ConversationViewStore } from "../features/chat/conversation-view";
const NotificationEntry = (props: Record<string, unknown>) => (
  <ApplicationContribution
    slot="yomni.app-conversations.notification-entry"
    context={{}}
    ownerProps={props}
  />
);
import {
  ConversationList,
  type ConversationListProps,
} from "../features/conversations/ConversationList";
import "./sidebar.css";
type SidebarSections =
  readonly import("@yomni/ui-runtime").WorkspaceSidebarSection[];
export interface SidebarProjectPresentation {
  readonly selectedOnly?: boolean;
  readonly sections?: SidebarSections | undefined;
  readonly layout: string;
  readonly onLayout: (value: string) => void;
  readonly conversationStyle: "classic" | "cards";
  readonly onConversationStyle: (style: "classic" | "cards") => void;
  readonly before: React.ReactNode;
  readonly after: React.ReactNode;
}
interface Props extends Omit<ConversationListProps, "activeId"> {
  readonly rail: boolean;
  readonly onToggleRail?: (() => void) | undefined;
  readonly modeControl?: React.ReactNode;
  readonly workspaceContent?: React.ReactNode;
  readonly sections?: SidebarSections | undefined;
  readonly conversationView: ConversationViewStore;
  readonly notificationClientId: string;
  readonly showNotifications?: boolean;
  readonly navigation?: React.ReactNode;
  readonly bottomNavigation?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly onAttention: (id: import("@yomni/contracts").SessionId) => void;
  readonly projects: (
    statusIds: readonly string[],
    presentation: SidebarProjectPresentation,
  ) => React.ReactNode;
  readonly settingsOpen: boolean;
  readonly onNew: () => void;
  readonly newProjectLabel?: string | undefined;
  readonly onConversationStyle: (style: "classic" | "cards") => void;
  readonly onSearch: () => void;
  readonly onSettings: () => void;
  readonly busy: boolean;
  readonly onCollapse: () => void;
}
export function Sidebar({
  rail,
  onCollapse,
  onToggleRail,
  modeControl,
  workspaceContent,
  sections,
  conversationView,
  notificationClientId,
  showNotifications = true,
  navigation,
  bottomNavigation,
  footer,
  onAttention,
  resetKey,
  projects,
  projectLabels,
  worktrees,
  items,
  settingsOpen,
  onNew,
  newProjectLabel,
  detailed = false,
  onConversationStyle,
  onSearch,
  onSelect,
  archived,
  onArchiveView,
  onUpdate,
  onDelete,
  busy,
}: Props): React.JSX.Element {
  const { palette, sidebar } = useInputPreferences();
  const { t, i18n } = useTranslation("core");
  const collapseLabel = i18n.language.startsWith("zh") ? "收起侧边栏" : "Collapse sidebar";
  const platform = useApplicationPlatform();
  const [preferredLayout, setLayout] = useSidebarLayout();
  const layout = rail ? "projects" : preferredLayout;
  const [showProjectChats, setShowProjectChats] = useState(
    () => localStorage.getItem("yomni.sidebar.recent-projects") === "true",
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
    worktrees,
    detailed,
    activeId: undefined,
    conversationView: settingsOpen ? undefined : conversationView,
    onSelect,
    onAttention,
    onUpdate,
    onDelete,
  };
  return (
    <>
      <AnimatedSidebarHeader className="yomni-workspace-heading">
        <Tide live />
        <div className="app-sidebar-brand">
          {modeControl ?? <YomniBrand className="app-sidebar-logo" />}
        </div>
        {showNotifications && (
          <NotificationEntry anchored clientId={notificationClientId} />
        )}
        {!rail && onToggleRail && (
          <Tooltip
            content={t(rail ? "navigation.hideRail" : "navigation.showRail")}
          >
            <button
              type="button"
              className="app-sidebar-header-action"
              aria-label={t(
                rail ? "navigation.hideRail" : "navigation.showRail",
              )}
              aria-pressed={rail}
              onClick={onToggleRail}
            >
              <Columns2 size={15} />
            </button>
          </Tooltip>
        )}
        <Tooltip content={collapseLabel + " (" + sidebar + ")"}>
          <button type="button" className="app-sidebar-header-action" aria-label={collapseLabel} onClick={onCollapse}>
            <PanelLeftClose size={15} />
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
        <button
          type="button"
          className="app-sidebar-new yomni-sidebar-navigation-button"
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onNew();
          }}
        >
          <SquarePen size={15} aria-hidden="true" />
          <span>{t("conversation.new")}</span>
          <Plus
            size={13}
            aria-hidden="true"
            style={{ marginInlineStart: "auto" }}
          />
        </button>
      </Tooltip>
      <button
        type="button"
        className="app-sidebar-search yomni-sidebar-navigation-button"
        aria-label={t("navigation.searchConversations")}
        onClick={onSearch}
      >
        <Search size={15} />
        <span>{t("navigation.quickSearch")}</span>
        <kbd>{palette.split("+").join(" ")}</kbd>
      </button>
      <div className="app-sidebar-work-scroll">
        {navigation}
        {workspaceContent !== undefined ? (
          workspaceContent
        ) : (
          <ProjectSections
            render={(statusIds) =>
              projects(statusIds, {
                sections,
                selectedOnly: rail,
                layout,
                onLayout: setLayout,
                conversationStyle: detailed ? "cards" : "classic",
                onConversationStyle,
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
                        scrollActive={(id) =>
                          items.find((item) => item.id === id)?.projectId ===
                          "independent"
                        }
                        onNew={onNew}
                        onConversationStyle={
                          layout === "merged" ? onConversationStyle : undefined
                        }
                        layout={layout}
                        onLayout={setLayout}
                        showProjectChats={!rail && showProjectChats}
                        onShowProjectChats={
                          !rail && layout === "projects"
                            ? () =>
                                setShowProjectChats((value) => {
                                  localStorage.setItem(
                                    "yomni.sidebar.recent-projects",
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
                              (!rail && showProjectChats) ||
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
        )}
      </div>
      {bottomNavigation}
      <div
        className="app-sidebar-plugin-above-footer"
        data-plugin-sidebar-above-footer
      />
      <div className="app-sidebar-bottom-row">
        {footer}
        <div className="app-sidebar-plugin-footer" data-plugin-sidebar-footer />
      </div>
    </>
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
