import { AnimatedSidebar, AnimatedSidebarContent, AnimatedSidebarHeader, AnimatedSidebarItem } from "@modera/ui";
import { MessageSquarePlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AppMark } from "./AppMark";
import {
  ConversationList,
  type ConversationListProps,
} from "../features/conversations/ConversationList";

interface Props extends ConversationListProps {
  readonly projects: React.ReactNode;
  readonly settingsOpen: boolean;
  readonly onNew: () => void;
  readonly onSettings: () => void;
}
export function Sidebar({
  scopeControl,
  projectLabels,
  scopeLabel,
  projects,
  items,
  activeId,
  settingsOpen,
  onNew,
  onSelect,
  onSettings,
  archived,
  onArchiveView,
  onUpdate,
  onDelete,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  return (
    <AnimatedSidebar><AnimatedSidebarContent>
      <AnimatedSidebarHeader>
        <AppMark />
        <span>{t("brand.name")}</span>
      </AnimatedSidebarHeader>
      <AnimatedSidebarItem active={!activeId && !settingsOpen} icon={<MessageSquarePlus size={17} />} onClick={onNew}>
        {t("conversation.new")}
      </AnimatedSidebarItem>
      {projects}
      <ConversationList
        scopeControl={scopeControl}
        projectLabels={projectLabels}
        scopeLabel={scopeLabel}
        items={items}
        activeId={settingsOpen ? undefined : activeId}
        archived={archived}
        onArchiveView={onArchiveView}
        onSelect={onSelect}
        onUpdate={onUpdate}
        onDelete={onDelete}
      />
    </AnimatedSidebarContent></AnimatedSidebar>
  );
}
