import type { NativeMaterialSource, NativeReference } from "./types";

export interface NativeMaterialDifference {
  attachmentId: string; target: string; generatedRevision: string;
  currentRevision?: string;
  state: "changed" | "removed" | "unavailable";
}

/** Historical provenance survives removing a material; no model execution is involved. */
export function nativeMaterialDifferences(sources: readonly NativeMaterialSource[], mounted: ReadonlySet<string>, revisions: ReadonlyMap<string, string | undefined>): NativeMaterialDifference[] {
  return sources.flatMap(source => {
    const currentRevision = revisions.get(source.attachmentId);
    if (mounted.has(source.attachmentId) && currentRevision === source.revision) return [];
    return [{ attachmentId: source.attachmentId, target: `${source.sessionId}:${source.messageId}`, generatedRevision: source.revision,
      ...(currentRevision ? { currentRevision } : {}), state: !mounted.has(source.attachmentId) ? "removed" as const : currentRevision ? "changed" as const : "unavailable" as const }];
  });
}

export function propagateNativeMaterialDifferences<T extends { target: string }>(nodeIds: readonly string[], structural: readonly { source: string; target: string }[], references: readonly NativeReference[], differences: readonly T[]): Map<string, T[]> {
  const overrides = new Set(references.map(edge => JSON.stringify([edge.source, edge.target])));
  const edges = [...structural.filter(edge => !overrides.has(JSON.stringify([edge.source, edge.target]))), ...references.filter(edge => !edge.excluded)];
  const known = new Set(nodeIds), result = new Map<string, T[]>();
  for (const difference of differences) {
    const visited = new Set<string>(), queue = [difference.target];
    for (let index = 0; index < queue.length; index++) {
      const id = queue[index]!;
      if (!known.has(id) || visited.has(id)) continue;
      visited.add(id); result.set(id, [...(result.get(id) ?? []), difference]);
      for (const edge of edges) if (edge.source === id) queue.push(edge.target);
    }
  }
  return result;
}
