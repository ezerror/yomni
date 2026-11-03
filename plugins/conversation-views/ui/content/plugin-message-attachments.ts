import type {
  ChatMessage,
  PluginMessageAttachment,
  RunChangesSummary,
} from "@anypal/contracts";

export function attachmentsFromChanges(
  changes: readonly RunChangesSummary[],
): PluginMessageAttachment[] {
  return changes.map(({ owner, panelId, resource }) => ({
    owner,
    id: panelId,
    resource,
  }));
}

/** Project declared plugin attachments and standard change summaries for message display. */
export function messagePluginAttachments(
  message: ChatMessage,
): readonly PluginMessageAttachment[] {
  return message.uiAttachments ?? attachmentsFromChanges(message.changes ?? []);
}
