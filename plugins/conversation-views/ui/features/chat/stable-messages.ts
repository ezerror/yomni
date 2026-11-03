import type { ChatMessage } from "@anypal/contracts";
export function reconcileMessages(
  previous: readonly ChatMessage[],
  next: readonly ChatMessage[],
): readonly ChatMessage[] {
  const old = new Map(previous.map((message) => [message.id, message]));
  const result = next.map((message) => {
    const cached = old.get(message.id);
    return cached && JSON.stringify(cached) === JSON.stringify(message)
      ? cached
      : message;
  });
  return previous.length === result.length &&
    result.every((message, index) => previous[index] === message)
    ? previous
    : result;
}
