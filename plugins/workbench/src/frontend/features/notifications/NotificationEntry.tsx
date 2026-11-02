import { Bell } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import { useNotifications } from "./useNotifications";
import { workbenchServices } from "../../services";
import { notificationClientId } from "./notification-client";
import "./notifications.css";
export function NotificationEntry({
  anchored = false,
}: {
  anchored?: boolean;
}) {
  const bounds = (button: HTMLButtonElement) => {
    const box = button.getBoundingClientRect();
    return anchored
      ? { x: box.x, y: box.y, width: box.width, height: box.height }
      : undefined;
  };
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
      onClick={(event) => {
        void workbenchServices()
          .notifications.center(
            notificationClientId,
            true,
            bounds(event.currentTarget),
          )
          .catch(console.warn);
      }}
    >
      <Bell size={anchored ? 15 : 18} />
      {count > 0 && <span>{count > 99 ? "99+" : count}</span>}
    </button>
  );
}
