import type {
  ComposerContextReference,
  ComposerResolvedContext,
} from "@anypal/contracts";

/** Only exact pinned coverage can keep a follow-up on its single native source. */
export function followupNeedsDraft(
  graph: ComposerContextReference,
  resolved: ComposerResolvedContext,
  references: readonly ComposerContextReference[],
): boolean {
  if (
    !graph.revision ||
    resolved.revision !== graph.revision ||
    resolved.truncated
  )
    throw new Error("Follow-up graph context changed");
  const covered = [graph, ...(resolved.consumedReferences ?? [])];
  return references.some(
    (reference) =>
      !reference.revision ||
      !covered.some(
        (source) =>
          source.providerId === reference.providerId &&
          source.resourceId === reference.resourceId &&
          source.revision === reference.revision,
      ),
  );
}
