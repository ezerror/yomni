import type { Conversation, ModelSelection } from "@modera/contracts";
import { readWorkbenchModel, writeWorkbenchModel } from "./workbench-model";

export const conversationModelKey = (projectId: string, sessionId: string) =>
  `modera.conversation.model.v1:${encodeURIComponent(projectId)}:${encodeURIComponent(sessionId)}`;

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
