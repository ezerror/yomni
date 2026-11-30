import type { NotificationRecord } from "@yomni/contracts";
import {
  isInboxItemActive,
  isSnoozed,
  needsAttention,
} from "../shared/inbox-state";

export type InboxTab = "now" | "later" | "history";
export function inInbox(item: NotificationRecord, tab: InboxTab) {
  if (tab === "now") return needsAttention(item);
  if (tab === "later") return isSnoozed(item);
  return !isInboxItemActive(item);
}
export function inboxItems(
  items: readonly NotificationRecord[],
  tab: InboxTab,
  query = "",
  project = "all",
  source = "all",
) {
  const search = query.trim().toLocaleLowerCase();
  return items
    .filter(
      (item) =>
        inInbox(item, tab) &&
        (project === "all" ||
          (project === "none"
            ? !item.projectId
            : item.projectId === project)) &&
        (source === "all" || item.source === source) &&
        (!search ||
          `${item.title}\n${item.body}\n${item.projectLabel ?? ""}\n${item.sourceLabel}`
            .toLocaleLowerCase()
            .includes(search)),
    )
    .sort(
      (a, b) =>
        (tab === "now" ? Number(b.pending) - Number(a.pending) : 0) ||
        (tab === "later"
          ? a.snoozedUntil!.localeCompare(b.snoozedUntil!)
          : 0) ||
        b.createdAt.localeCompare(a.createdAt),
    );
}
