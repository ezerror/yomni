import type { NativeContextCapture } from "./native-context-capture";

export interface NativeContextDifference {
  source: string; target: string; generatedRevision: string; currentRevision?: string;
  state: "changed" | "removed" | "unavailable";
  reason: "content" | "topology";
}

export function nativeContextDifferences(receipts: readonly { sessionId: string; messageId: string; context?: NativeContextCapture }[], mountedNodes: ReadonlySet<string>, revisions: ReadonlyMap<string, string | undefined>, topology: ReadonlyMap<string, string | undefined>): NativeContextDifference[] {
  const result: NativeContextDifference[] = [];
  for (const receipt of receipts) {
    const capture = receipt.context;
    if (!capture) continue;
    const target = `${receipt.sessionId}:${receipt.messageId}`;
    for (const source of capture.sources.filter(source => source.kind === "node")) {
      const currentRevision = revisions.get(source.source);
      if (mountedNodes.has(source.source) && currentRevision === source.revision) continue;
      result.push({ source: source.source, target, generatedRevision: source.revision, ...(currentRevision ? { currentRevision } : {}), reason: "content", state: !mountedNodes.has(source.source) ? "removed" : currentRevision ? "changed" : "unavailable" });
    }
    if (capture.topologyHash && topology.get(target) !== capture.topologyHash) {
      const currentRevision = topology.get(target);
      result.push({ source: target, target, generatedRevision: capture.topologyHash, ...(currentRevision ? { currentRevision } : {}), reason: "topology", state: currentRevision ? "changed" : "unavailable" });
    }
  }
  return result;
}
