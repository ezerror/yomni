import { Bell } from "lucide-react";
import { Tooltip } from "@modera/ui";
import { useTranslation } from "react-i18next";
import { useNotifications } from "./useNotifications";
import "./notifications.css";
export function NotificationEntry() {
  const { snapshot, error } = useNotifications();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const count = snapshot?.items.filter((item) => !item.read).length ?? 0;
  return (
    <Tooltip content={zh ? "消息" : "Notifications"}>
      <button
        className="notification-entry"
        aria-label={
          zh
            ? `消息，${count} 条未读${error ? "，加载失败" : ""}`
            : `Notifications, ${count} unread`
        }
        onClick={() => {
          void window.modera.notifications.center(true);
        }}
      >
        <Bell size={18} />
        {count > 0 && <span>{count > 99 ? "99+" : count}</span>}
      </button>
    </Tooltip>
  );
}
