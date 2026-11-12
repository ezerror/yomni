import { Tooltip } from "@yomni/ui/tooltip";
import { Home, Settings } from "@yomni/ui/icons";
import type { PluginUiDescriptor } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import {
  WorkbenchEntry,
  WorkbenchDropZone,
  type WorkbenchNavigationItem,
} from "./WorkbenchNavigation";
export { workbenchTitle } from "./WorkbenchNavigation";

export function ActivityBar({
  hasUnread = false,
  items,
  active,
  onHome,
  onSettings,
  onWorkbench,
  showNotifications = true,
  entries = [],
  tasksEntry,
  notificationEntry,
  updatesEntry,
  onMove,
  accountMenu,
}: {
  hasUnread?: boolean;
  accountMenu?: React.ReactNode;
  entries?: readonly WorkbenchNavigationItem[];
  tasksEntry?: React.ReactNode;
  notificationEntry?: React.ReactNode;
  updatesEntry?: React.ReactNode;
  onMove?: ((id: string, sidebar: boolean) => void) | undefined;
  showNotifications?: boolean;
  items: readonly PluginUiDescriptor[];
  active: string;
  onHome(): void;
  onSettings(): void;
  onWorkbench(id: string): void;
}) {
  const { i18n, t } = useTranslation("core");
  const home = i18n.language.startsWith("zh") ? "主页" : "Home";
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
        <Tooltip content={home} side="right">
          <button
            type="button"
            aria-label={home}
            aria-current={active === "home" ? "page" : undefined}
            onClick={onHome}
          >
            <Home size={18} selected={active === "home"} />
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
        {items.map((item) => (
          <WorkbenchEntry
            key={item.id}
            item={item}
            active={active}
            onOpen={onWorkbench}
            onMove={onMove}
          />
        ))}
        {entries.map((entry) => (
          <WorkbenchEntry
            key={entry.id}
            entry={entry}
            active={active}
            onOpen={onWorkbench}
            onMove={onMove}
          />
        ))}
      </WorkbenchDropZone>
      <div className="activity-bar-footer">
        {updatesEntry}
        {tasksEntry}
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
