import type { ConversationSummary } from "@anypal/contracts";

/** Identity scopes drafts only; the actual project ID still travels to the host. */
export function assistantComposerScope(
  projectId: string,
  assistantId?: string,
): string {
  return assistantId ? `assistant:${assistantId}` : projectId;
}

export function conversationMatchesMode(
  conversation: ConversationSummary,
  assistantId?: string,
): boolean {
  return assistantId
    ? conversation.assistant?.id === assistantId &&
        conversation.assistant.kind === "chat"
    : !conversation.assistant;
}
