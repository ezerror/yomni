import type {
  ChatMessage,
  PluginMessageAttachment,
  RunChangesSummary,
} from "@modera/contracts";

export function attachmentsFromChanges(
  changes: readonly RunChangesSummary[],
): PluginMessageAttachment[] {
  return changes.map(({ owner, panelId, resource }) => ({
    owner,
    id: panelId,
    resource,
  }));
}

/** Read old transcripts without rewriting them or interpreting provider data. */
export function messagePluginAttachments(
  message: ChatMessage,
): readonly PluginMessageAttachment[] {
  return message.uiAttachments ?? attachmentsFromChanges(message.changes ?? []);
}
