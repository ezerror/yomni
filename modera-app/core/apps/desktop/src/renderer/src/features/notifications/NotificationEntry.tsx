import { Bell } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNotifications } from "./useNotifications";
import "./notifications.css";
export function NotificationEntry() {
  const { snapshot, error } = useNotifications();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const count =
    snapshot?.items.filter(
      (item) => item.pending || (!item.read && !item.resolvedAt),
    ).length ?? 0;
  return (
    <button
      className="notification-entry"
      aria-label={
        zh
          ? `消息，${count} 条待处理${error ? "，加载失败" : ""}`
          : `Notifications, ${count} awaiting attention`
      }
      onClick={() => {
        void window.modera.notifications.center(true);
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse")
          void window.modera.notifications.preview(true);
      }}
      onPointerLeave={() => {
        void window.modera.notifications.preview(false);
      }}
    >
      <Bell size={18} />
      {count > 0 && <span>{count > 99 ? "99+" : count}</span>}
    </button>
  );
}
