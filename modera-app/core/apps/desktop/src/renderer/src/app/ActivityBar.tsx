import { Tooltip } from "@modera/ui";
import { AppUpdateEntry } from "../features/app-updates/AppUpdateEntry";
import {
  Home,
  Settings,
  Box,
  CalendarDays,
  Clock,
  Files,
  Blocks,
  Network,
  Waypoints,
  KanbanSquare,
} from "@modera/ui/icons";
import { localizeMetadata, type PluginUiDescriptor } from "@modera/contracts";
import { useTranslation } from "react-i18next";
import { NotificationEntry } from "../features/notifications/NotificationEntry";

export function workbenchTitle(item: PluginUiDescriptor, language: string) {
  return item.workbench
    ? localizeMetadata(item.workbench, language).title
    : item.id;
}
export function ActivityBar({
  hasUnread = false,
  items,
  active,
  onHome,
  onSettings,
  onPlugins,
  onWorkbench,
  showNotifications = true,
}: {
  hasUnread?: boolean;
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
      <div className="activity-bar-primary">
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
        {items.map((item) => {
          const title = workbenchTitle(item, i18n.language);
          const Icon = {
            box: Box,
            calendar: CalendarDays,
            clock: Clock,
            files: Files,
            network: Network,
            waypoints: Waypoints,
            kanban: KanbanSquare,
          }[item.workbench?.icon ?? "box"];
          return (
            <Tooltip key={item.id} content={title} side="right">
              <button
                type="button"
                aria-label={title}
                aria-current={active === item.id ? "page" : undefined}
                onClick={() => onWorkbench(item.id)}
              >
                <Icon size={18} selected={active === item.id} />
              </button>
            </Tooltip>
          );
        })}
        <Tooltip content={t("plugins.title")} side="right">
          <button
            type="button"
            aria-label={t("plugins.title")}
            aria-current={active === "plugins" ? "page" : undefined}
            onClick={onPlugins}
          >
            <Blocks size={18} selected={active === "plugins"} />
          </button>
        </Tooltip>
      </div>
      <div className="activity-bar-footer">
        <AppUpdateEntry />
        {showNotifications && <NotificationEntry />}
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
      </div>
    </nav>
  );
}
