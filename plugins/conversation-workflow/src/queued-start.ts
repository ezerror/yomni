import type { ChatMessage } from "@yomni/contracts";
import type { RunQueuedStart } from "@yomni/contracts/run-state";

export function restoreQueuedStart(
  pending: readonly ChatMessage[],
  saved: RunQueuedStart,
  error: string,
  now: string,
): readonly ChatMessage[] {
  const mark = (message: ChatMessage): ChatMessage => ({
    ...message,
    queueFailure: { message: error, failedAt: now, retryOnly: true },
  });
  if (pending.some((item) => item.id === saved.message.id))
    return pending.map((item) => item.id === saved.message.id ? mark(item) : item);

  const preceding = new Set(saved.precedingIds);
  const next = pending.findIndex((item) => !preceding.has(item.id));
  const position = next < 0 ? pending.length : next;
  return [...pending.slice(0, position), mark(saved.message), ...pending.slice(position)];
}
