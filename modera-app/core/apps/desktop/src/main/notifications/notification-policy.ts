import type {
  NotificationPreferences,
  NotificationRecord,
} from "@modera/contracts";
export function notificationDelivery(
  item: NotificationRecord,
  preferences: NotificationPreferences,
  context: {
    focused: boolean;
    projectId?: string | undefined;
    sessionId?: string | undefined;
  },
): "none" | "banner" | "desktop" {
  if (
    preferences.doNotDisturb ||
    preferences.mutedSources.includes(item.source)
  )
    return "none";
  if (!context.focused) return preferences.desktop ? "desktop" : "none";
  if (
    item.target?.type === "conversation" &&
    item.target.sessionId === context.sessionId &&
    item.projectId === context.projectId
  )
    return "none";
  return "banner";
}
