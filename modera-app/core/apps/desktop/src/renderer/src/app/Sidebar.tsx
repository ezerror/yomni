import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  AnimatedSidebarHeader,
  AnimatedSidebarItem,
  AnimatedSidebarFooter,
} from "@modera/ui";
import {
  Clock,
  MessageSquarePlus,
  PanelLeftClose,
  Search,
  Settings,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { AppMark } from "./AppMark";
import {
  ConversationList,
  type ConversationListProps,
} from "../features/conversations/ConversationList";
import "./sidebar.css";

interface Props extends ConversationListProps {
  readonly projects: React.ReactNode;
  readonly settingsOpen: boolean;
  readonly onNew: () => void;
  readonly onSearch: () => void;
  readonly onSettings: () => void;
  readonly recent: boolean;
  readonly busy: boolean;
  readonly newProjectLabel: string;
  readonly onRecent: () => void;
  readonly onCollapse: () => void;
}
export function Sidebar({
  projectLabels,
  scopeLabel,
  scopeKey,
  resetKey,
  scopeDescription,
  projects,
  items,
  activeId,
  settingsOpen,
  onNew,
  onSearch,
  onSelect,
  onSettings,
  archived,
  onArchiveView,
  onUpdate,
  onDelete,
  recent,
  busy,
  newProjectLabel,
  onRecent,
  onCollapse,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  return (
    <AnimatedSidebar className="app-sidebar">
      <AnimatedSidebarContent>
        <AnimatedSidebarHeader>
          <AppMark />
          <span>{t("brand.name")}</span>
          <button
            className="app-sidebar-collapse"
            type="button"
            title={t("navigation.collapseSidebar")}
            aria-label={t("navigation.collapseSidebar")}
            onClick={onCollapse}
          >
            <PanelLeftClose size={18} aria-hidden="true" />
          </button>
        </AnimatedSidebarHeader>
        <button
          type="button"
          className="app-sidebar-new"
          disabled={busy}
          title={t("navigation.newInProject", { project: newProjectLabel })}
          onClick={onNew}
        >
          <MessageSquarePlus size={17} aria-hidden="true" />
          {t("conversation.new")}
        </button>
        <AnimatedSidebarItem
          className="app-sidebar-search"
          aria-label={t("navigation.searchConversations")}
          icon={<Search size={17} />}
          badge={<kbd>Ctrl K</kbd>}
          onClick={onSearch}
        >
          {t("navigation.searchConversations")}
        </AnimatedSidebarItem>
        <AnimatedSidebarItem
          className="app-sidebar-recent"
          active={recent}
          disabled={busy}
          icon={<Clock size={17} />}
          onClick={onRecent}
        >
          {t("conversations.recentScope")}
        </AnimatedSidebarItem>
        {projects}
        <ConversationList
          projectLabels={projectLabels}
          scopeLabel={scopeLabel}
          scopeKey={scopeKey}
          resetKey={resetKey}
          scopeDescription={scopeDescription}
          items={items}
          activeId={settingsOpen ? undefined : activeId}
          archived={archived}
          onArchiveView={onArchiveView}
          onSelect={onSelect}
          onUpdate={onUpdate}
          onDelete={onDelete}
        />
        <AnimatedSidebarFooter>
          <AnimatedSidebarItem
            aria-label={t("navigation.openSettings")}
            icon={<Settings size={17} />}
            onClick={onSettings}
          >
            {t("navigation.settings")}
          </AnimatedSidebarItem>
        </AnimatedSidebarFooter>
      </AnimatedSidebarContent>
    </AnimatedSidebar>
  );
}
