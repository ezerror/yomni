import { PublicTasks } from "../features/public-capabilities/PublicTasks";
import { Tooltip } from "@anypal/ui";
import { AppUpdateEntry } from "../features/app-updates/AppUpdateEntry";
import { Home, Settings } from "@anypal/ui/icons";
import type { PluginUiDescriptor } from "@anypal/contracts";
import { useTranslation } from "react-i18next";
import { NotificationEntry } from "../features/notifications/NotificationEntry";
import { WorkbenchEntry, WorkbenchDropZone } from "./WorkbenchNavigation";
export { workbenchTitle } from "./WorkbenchNavigation";

export function ActivityBar({
  hasUnread = false,
  items,
  active,
  onHome,
  onSettings,
  onPlugins,
  onWorkbench,
  showNotifications = true,
  showPlugins = true,
  showConnectors = true,
  onMove,
  accountMenu,
  tasks,
}: {
  tasks?: React.ReactNode;
  hasUnread?: boolean;
  accountMenu?: React.ReactNode;
  showPlugins?: boolean;
  showConnectors?: boolean;
  onMove(id: string, sidebar: boolean): void;
  showNotifications?: boolean;
  items: readonly PluginUiDescriptor[];
  active: string;
  onHome(): void;
  onSettings(): void;
  onPlugins(): void;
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
        onMove={onMove}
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
        {showPlugins && (
          <WorkbenchEntry active={active} onOpen={onPlugins} onMove={onMove} />
        )}
        {showConnectors && (
          <WorkbenchEntry
            builtinId="connectors"
            active={active}
            onOpen={onWorkbench}
            onMove={onMove}
          />
        )}
      </WorkbenchDropZone>
      <div className="activity-bar-footer">
        <AppUpdateEntry />
        {tasks ?? <PublicTasks />}
        {showNotifications && <NotificationEntry />}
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
