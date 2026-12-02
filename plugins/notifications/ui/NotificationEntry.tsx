import { Bell } from "@yomni/ui/icons";
import { IconButton } from "@yomni/ui/primitives";
import { useTranslation } from "react-i18next";
import { useNotifications } from "./useNotifications";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type { NotificationAnchor } from "@yomni/contracts/notifications-entry";
import { needsAttention } from "../shared/inbox-state";
import "./notification-entry.css";
export function NotificationEntry({
  anchored = false,
  clientId,
  onOpen,
}: {
  anchored?: boolean;
  clientId: string;
  onOpen?:
    | ((anchor?: NotificationAnchor) => void | Promise<unknown>)
    | undefined;
}) {
  const { notifications } = useApplicationServices();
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
    snapshot?.items.filter((item) => item.pending && needsAttention(item))
      .length ?? 0;
  const unread = snapshot?.items.some(
    (item) => !item.pending && needsAttention(item),
  );
  return (
    <IconButton
      className="notification-entry"
      variant="quiet"
      aria-label={
        zh
          ? `消息，${count} 条待处理${error ? "，加载失败" : ""}`
          : `Notifications, ${count} awaiting attention`
      }
      onClick={(event) => {
        const anchor = bounds(event.currentTarget);
        void Promise.resolve()
          .then(() =>
            onOpen
              ? onOpen(anchor)
              : notifications.center(clientId, true, anchor),
          )
          .catch(console.warn);
      }}
    >
      <Bell size={anchored ? 15 : 18} aria-hidden="true" />
      {count > 0 && (
        <span className="notification-entry-count" aria-hidden="true">
          <span>{count > 99 ? "99+" : count}</span>
        </span>
      )}
      {count === 0 && unread && (
        <span className="notification-unread-dot" aria-hidden="true" />
      )}
    </IconButton>
  );
}

export default NotificationEntry;
