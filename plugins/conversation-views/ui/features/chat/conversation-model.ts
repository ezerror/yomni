import type { ConversationWorkflowSnapshot as Conversation } from "@yomni/contracts/conversation-workflow";
import type { ModelProfile, ModelSelection } from "@yomni/contracts";
import { modelHarnesses } from "@yomni/model-catalog";
import { readWorkbenchModel, writeWorkbenchModel } from "./workbench-model";
import { yomniChatHarness } from "./tab-launch-runtimes";

export function conversationTranscriptMode(
  profile: ModelProfile | undefined,
  selection: ModelSelection,
): "yomni" | "cli" {
  // Pi also uses the host model adapter, so the wire protocol alone cannot identify a CLI runtime.
  return profile?.connection?.kind === "agent" ||
    (selection.harness && selection.harness !== yomniChatHarness)
    ? "cli"
    : "yomni";
}

export function supportsConversationExecutor(
  profile: ModelProfile | undefined,
  selection: ModelSelection,
): boolean {
  if (profile?.connection?.kind === "agent") return false;
  const harness = selection.harness
    ? profile?.harnesses?.find((item) => item.id === selection.harness)
    : modelHarnesses(profile, selection.model)[0];
  return !harness?.protocol;
}

export const conversationModelKey = (
  projectId: string | undefined,
  sessionId: string,
) =>
  `yomni.conversation.model.v1:${encodeURIComponent(projectId ?? "")}:${encodeURIComponent(sessionId)}`;

export function conversationModelLocked(
  conversation: Conversation | null,
): boolean {
  if (conversation?.delegateExecution) return true;
  return (
    !!conversation?.executionBinding &&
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
    conversation.modelSelection ??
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
