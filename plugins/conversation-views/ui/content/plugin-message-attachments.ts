import type {
  ChatMessage,
  PluginMessageAttachment,
  RunChangesSummary,
} from "@yomni/contracts";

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
  office = false,
): readonly PluginMessageAttachment[] {
  const reviews = attachmentsFromChanges(message.changes ?? []);
  const items = message.uiAttachments ?? reviews;
  return office ? items.filter(item => !reviews.some(review =>
    review.owner === item.owner && review.id === item.id && review.resource === item.resource
  )) : items;
}
