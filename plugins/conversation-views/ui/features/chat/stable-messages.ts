import type { ChatMessage } from "@yomni/contracts";
export function reconcileMessages(
  previous: readonly ChatMessage[],
  next: readonly ChatMessage[],
): readonly ChatMessage[] {
  const old = new Map(previous.map((message) => [message.id, message]));
  const result = next.map((message) => {
    const cached = old.get(message.id);
    if (!cached || cached === message) return message;
    const { content, thinking, ...metadata } = message;
    const { content: previousContent, thinking: previousThinking, ...previousMetadata } = cached;
    return content === previousContent && thinking === previousThinking &&
      JSON.stringify(metadata) === JSON.stringify(previousMetadata) ? cached : message;
  });
  return previous.length === result.length &&
    result.every((message, index) => previous[index] === message)
    ? previous
    : result;
}
