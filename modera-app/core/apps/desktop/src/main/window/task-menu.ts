import type { ConversationSummary } from "@modera/contracts";

export function taskMenuGroups(items: readonly ConversationSummary[]) {
  const visible = items.filter(
    (item) => !item.deletedAt && !item.archived && !item.hidden,
  );
  visible.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return [
    {
      label: "运行中",
      items: visible.filter(
        (item) =>
          item.run &&
          ["starting", "running", "pause-requested", "paused"].includes(
            item.run.status,
          ),
      ),
    },
    { label: "已置顶", items: visible.filter((item) => item.pinned) },
    { label: "最近任务", items: visible.slice(0, 12) },
  ];
}
