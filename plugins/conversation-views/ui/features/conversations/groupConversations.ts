import type { ConversationWorkflowSummary as ConversationSummary } from "@anypal/contracts/conversation-workflow";

export type ConversationGroup =
  | "pinned"
  | "today"
  | "yesterday"
  | "week"
  | "older";

/** Calendar boundaries use local time, including daylight-saving transitions. */
export function groupConversations(
  items: readonly ConversationSummary[],
  archived: boolean,
  now = new Date(),
): { key: ConversationGroup; items: ConversationSummary[] }[] {
  const midnight = (daysAgo: number): number =>
    new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - daysAgo,
    ).getTime();
  const groups: Record<ConversationGroup, ConversationSummary[]> = {
    pinned: [],
    today: [],
    yesterday: [],
    week: [],
    older: [],
  };
  const sorted = [...items].sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
  );
  for (const item of sorted) {
    if (item.deletedAt || Boolean(item.archived) !== archived) continue;
    const time = new Date(item.updatedAt).getTime();
    const key = item.pinned
      ? "pinned"
      : time >= midnight(0)
        ? "today"
        : time >= midnight(1)
          ? "yesterday"
          : time >= midnight(6)
            ? "week"
            : "older";
    groups[key].push(item);
  }
  return (Object.keys(groups) as ConversationGroup[])
    .map((key) => ({ key, items: groups[key] }))
    .filter((group) => group.items.length > 0);
}
