import type { Conversation } from "@modera/contracts";

export function conversationAttachmentIds(current: Conversation): string[] {
  const messages = [
    ...current.messages,
    ...(current.pendingInputs ?? []),
    ...(current.toolExecution
      ? [current.toolExecution.assistant, ...current.toolExecution.results]
      : []),
  ];
  return [
    ...new Set(
      messages.flatMap(
        (message) => message.attachments?.map((item) => item.id) ?? [],
      ),
    ),
  ];
}

/** Retain identity and cleanup acknowledgements, never user-authored payloads. */
export function conversationTombstone(current: Conversation): Conversation {
  return {
    id: current.id,
    projectId: current.projectId,
    createdAt: current.createdAt,
    updatedAt: current.updatedAt,
    title: "已删除的对话",
    messages: [],
    deletedAt: current.deletedAt ?? new Date().toISOString(),
    pendingObservations: [],
    pendingAttachmentCleanup: [
      ...new Set([
        ...(current.pendingAttachmentCleanup ?? []),
        ...conversationAttachmentIds(current),
      ]),
    ],
    ...(current.pendingPluginCleanup
      ? { pendingPluginCleanup: current.pendingPluginCleanup }
      : {}),
  };
}
