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
): "none" | "desktop" {
  if (
    !preferences.desktop ||
    preferences.doNotDisturb ||
    preferences.mutedSources.includes(item.source)
  )
    return "none";
  if (
    context.focused &&
    !item.pending &&
    item.target?.type === "conversation" &&
    item.target.sessionId === context.sessionId &&
    item.projectId === context.projectId
  )
    return "none";
  return "desktop";
}
