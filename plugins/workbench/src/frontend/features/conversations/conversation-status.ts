import type { TaskSnapshot } from "@anypal/contracts";

export function conversationStatusIds(
  unread: ReadonlySet<string>,
  activity: Readonly<Record<string, string>>,
  tasks: readonly TaskSnapshot[],
  failures: readonly TaskSnapshot[],
): ReadonlySet<string> {
  return new Set([
    ...unread,
    ...Object.keys(activity),
    ...tasks.flatMap((task) =>
      task.binding.sessionId ? [task.binding.sessionId] : [],
    ),
    ...failures.flatMap((failure) =>
      failure.binding.sessionId ? [failure.binding.sessionId] : [],
    ),
  ]);
}
