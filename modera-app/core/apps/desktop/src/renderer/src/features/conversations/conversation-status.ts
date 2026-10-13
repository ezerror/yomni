import type { BackgroundTask, BackgroundTaskFailure } from "@modera/contracts";

export function conversationStatusIds(
  unread: ReadonlySet<string>,
  activity: Readonly<Record<string, string>>,
  tasks: readonly BackgroundTask[],
  failures: readonly BackgroundTaskFailure[],
): ReadonlySet<string> {
  return new Set([
    ...unread,
    ...Object.keys(activity),
    ...tasks.map((task) => task.sessionId),
    ...failures.map((failure) => failure.sessionId),
  ]);
}
