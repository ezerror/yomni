import type { NativeCanvas } from "./types";

/** Immutable generation provenance, not an editable reference or a material-summary link. */
export function nativeMaterialDraftEdges(receipts: NativeCanvas["draftReceipts"]) {
  return (receipts ?? []).flatMap(receipt => receipt.sources.filter(source => source.source.startsWith("standalone:")).map(source => ({
    id: `draft-material:${receipt.draftId}:${source.source}`,
    source: source.source,
    target: `${receipt.sessionId}:${receipt.messageId}`,
    excluded: source.excluded,
  })));
}
