import type { NotificationRecord } from "@yomni/contracts";

export type InboxTab = "now" | "history";
export function inInbox(item: NotificationRecord, tab: InboxTab) {
  const current = item.pending || (!item.read && !item.resolvedAt);
  return tab === "now" ? current : !current;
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
        b.createdAt.localeCompare(a.createdAt),
    );
}
