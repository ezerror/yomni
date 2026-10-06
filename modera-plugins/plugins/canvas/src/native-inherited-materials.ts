import { nativeContextTopology } from "./native-references";
import type { NativeCanvas, NativeDraftNode, NativeReference } from "./types";

/** Generation evidence flows only through expanded ancestry, not summary provenance. */
export function nativeInheritedMaterials(structural: readonly { source: string; target: string }[], references: readonly NativeReference[], roots: NativeDraftNode["sources"], receipts: NativeCanvas["draftReceipts"]): string[] {
  const topology = nativeContextTopology(structural, references, roots);
  const expanded = new Set(roots.filter(root => root.depth === "full" && !root.excluded && !root.source.startsWith("standalone:")).map(root => root.source));
  for (const edge of topology.edges) {
    expanded.add(edge[1]!);
    if (edge[2] === "full") expanded.add(edge[0]!);
  }
  const excluded = new Set(roots.filter(root => root.excluded && root.source.startsWith("standalone:")).map(root => root.source));
  const sources = new Set(roots.filter(root => !root.excluded && root.source.startsWith("standalone:")).map(root => root.source));
  const explicitlyIncluded = new Set(sources);
  for (const receipt of receipts ?? []) {
    if (!expanded.has(`${receipt.sessionId}:${receipt.messageId}`)) continue;
    for (const root of receipt.sources) if (root.excluded && root.source.startsWith("standalone:") && !explicitlyIncluded.has(root.source)) excluded.add(root.source);
    const materials = receipt.context ? receipt.context.sources.filter(source => source.kind === "material").map(source => source.source) : receipt.sources.filter(source => !source.excluded && source.source.startsWith("standalone:")).map(source => source.source);
    for (const source of materials) if (!excluded.has(source)) sources.add(source);
    if (sources.size > 1000) throw new Error("Inherited material context exceeds budget");
  }
  return [...sources].filter(source => !excluded.has(source)).sort();
}
