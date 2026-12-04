import type { ChatMessage } from "@yomni/contracts";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";

export function reconcileConversation(
  previous: ConversationWorkflowSnapshot | null | undefined,
  next: ConversationWorkflowSnapshot,
): ConversationWorkflowSnapshot {
  const sameConversation = previous?.id === next.id && previous.projectId === next.projectId;
  if (sameConversation && previous.recordRevision !== undefined &&
      previous.recordRevision === next.recordRevision && previous.runRevision === next.runRevision &&
      previous.updatedAt === next.updatedAt) return previous;
  return {
    ...next,
    messages: reconcileMessages(sameConversation ? previous.messages : [], next.messages),
  };
}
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
