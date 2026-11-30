import type { NotificationRecord } from "@yomni/contracts";

export const snoozePresets = ["30m", "1h", "1d"] as const;
export type SnoozePreset = (typeof snoozePresets)[number];

export const snoozeMinutes: Record<SnoozePreset, number> = {
  "30m": 30,
  "1h": 60,
  "1d": 1440,
};

export function isInboxItemActive(item: NotificationRecord) {
  return item.pending || (!item.read && !item.resolvedAt);
}

export function isSnoozed(item: NotificationRecord) {
  return isInboxItemActive(item) && !!item.snoozedUntil;
}

export function needsAttention(item: NotificationRecord) {
  return isInboxItemActive(item) && !item.snoozedUntil;
}
