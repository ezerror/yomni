import type { Conversation, ModelSelection } from "@anypal/contracts";
import { readWorkbenchModel, writeWorkbenchModel } from "./workbench-model";

export const conversationModelKey = (projectId: string, sessionId: string) =>
  `pal.conversation.model.v1:${encodeURIComponent(projectId)}:${encodeURIComponent(sessionId)}`;

export function conversationModelLocked(
  conversation: Conversation | null,
): boolean {
  if (conversation?.delegateExecution) return true;
  // Existing assistant chats predate the model policy field and refresh it on their next turn.
  return (
    !!conversation?.executionBinding &&
    conversation.assistant?.kind !== "chat" &&
    conversation.executionBinding.modelPolicy !== "conversation"
  );
}

export function conversationModel(
  conversation: Conversation | null,
  fallback: ModelSelection,
): ModelSelection {
  if (!conversation) return fallback;
  return (
    readWorkbenchModel(
      conversationModelKey(conversation.projectId, conversation.id),
    ) ??
    conversation.pendingObservations?.at(-1)?.selection ??
    fallback
  );
}

export function saveConversationModel(
  conversation: Conversation,
  selection: ModelSelection,
): void {
  writeWorkbenchModel(
    conversationModelKey(conversation.projectId, conversation.id),
    selection,
  );
}
