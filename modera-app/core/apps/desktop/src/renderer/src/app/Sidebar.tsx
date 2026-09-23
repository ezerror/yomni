import { MessageSquarePlus, Settings } from "lucide-react";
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
    <aside className="sidebar">
      <div className="brand">
        <AppMark />
        <span>{t("brand.name")}</span>
      </div>
      <button className="new-button" type="button" onClick={onNew}>
        <MessageSquarePlus size={17} />
        {t("conversation.new")}
      </button>
      {projects}
      <ConversationList
        items={items}
        activeId={settingsOpen ? undefined : activeId}
        archived={archived}
        onArchiveView={onArchiveView}
        onSelect={onSelect}
        onUpdate={onUpdate}
        onDelete={onDelete}
      />
      <button
        className={`settings-button${settingsOpen ? " active" : ""}`}
        type="button"
        onClick={onSettings}
      >
        <Settings size={17} />
        {t("navigation.settings")}
      </button>
    </aside>
  );
}
