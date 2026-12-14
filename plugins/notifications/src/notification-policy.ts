import type {
  NotificationPreferences,
  NotificationRecord,
} from "@yomni/contracts";
export function suppressReminder(
  item: NotificationRecord,
  preferences: NotificationPreferences,
  now = Date.now(),
) {
  return (
    (preferences.doNotDisturb &&
      (preferences.quietUntil === undefined || preferences.quietUntil > now)) ||
    preferences.mutedSources.includes(item.source) ||
    !!preferences.mutedKinds?.includes(item.kind ?? "message")
  );
}

export function notificationDelivery(
  item: NotificationRecord,
  preferences: NotificationPreferences,
  context: {
    focused: boolean;
    projectId?: string | undefined;
    sessionId?: string | undefined;
  },
): "none" | "desktop" {
  if (!preferences.desktop || suppressReminder(item, preferences))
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
