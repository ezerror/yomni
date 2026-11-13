import { Tooltip } from "@yomni/ui/tooltip";
import { MessageSquarePlus, Settings } from "@yomni/ui/icons";
import type { PluginUiDescriptor } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import {
  WorkbenchEntry,
  WorkbenchDropZone,
  type WorkbenchNavigationItem,
} from "./WorkbenchNavigation";
import { resolveWorkbenchOrder } from "./workbench-placement";
export { workbenchTitle } from "./WorkbenchNavigation";

export function ActivityBar({
  hasUnread = false,
  items,
  active,
  onNewConversation,
  onSettings,
  onWorkbench,
  showNotifications = true,
  entries = [],
  tasksEntry,
  notificationEntry,
  updatesEntry,
  onMove,
  accountMenu,
  order,
}: {
  hasUnread?: boolean;
  accountMenu?: React.ReactNode;
  entries?: readonly WorkbenchNavigationItem[];
  order?: readonly string[];
  tasksEntry?: React.ReactNode;
  notificationEntry?: React.ReactNode;
  updatesEntry?: React.ReactNode;
  onMove?: ((id: string, sidebar: boolean) => void) | undefined;
  showNotifications?: boolean;
  items: readonly PluginUiDescriptor[];
  active: string;
  onNewConversation(): void;
  onSettings(): void;
  onWorkbench(id: string): void;
}) {
  const { i18n, t } = useTranslation("core");
  const newConversation = t("conversation.new");
  return (
    <nav
      className="activity-bar"
      aria-label={
        i18n.language.startsWith("zh") ? "工作台导航" : "Workbench navigation"
      }
    >
      <WorkbenchDropZone
        className="activity-bar-primary"
        sidebar={false}
        onMove={(id, sidebar) => onMove?.(id, sidebar)}
      >
        <Tooltip content={newConversation} side="right">
          <button
            type="button"
            aria-label={newConversation}
            onClick={onNewConversation}
          >
            <MessageSquarePlus size={18} />
            {hasUnread && (
              <span
                className="conversation-unread-dot activity-unread-dot"
                aria-label={t("conversations.unread", {
                  defaultValue: "有未读对话",
                })}
              />
            )}
          </button>
        </Tooltip>
        {resolveWorkbenchOrder(order ?? [], [
          ...items.map((item) => item.id),
          ...entries.map((entry) => entry.id),
        ]).map((id) => {
          const item = items.find((item) => item.id === id);
          const entry = entries.find((entry) => entry.id === id);
          return item || entry ? (
            <WorkbenchEntry
              key={id}
              item={item}
              entry={entry}
              active={active}
              onOpen={onWorkbench}
              onMove={onMove}
            />
          ) : null;
        })}
      </WorkbenchDropZone>
      <div className="activity-bar-footer">
        {tasksEntry}
        {updatesEntry}
        {showNotifications && notificationEntry}
        {accountMenu ?? (
          <Tooltip content={t("navigation.settings")} side="right">
            <button
              type="button"
              aria-label={t("navigation.settings")}
              aria-current={active === "settings" ? "page" : undefined}
              onClick={onSettings}
            >
              <Settings size={18} selected={active === "settings"} />
            </button>
          </Tooltip>
        )}
      </div>
    </nav>
  );
}
