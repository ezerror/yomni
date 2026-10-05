import type { NativeReference } from "./types";
import type { NativeTurn } from "./native-turns";
import { turnKey } from "./project-map";

function contextEdges(structural: readonly { source: string; target: string }[], references: readonly NativeReference[]) {
  const overrides = new Set(references.map(edge => JSON.stringify([edge.source, edge.target])));
  return [...structural.filter(edge => !overrides.has(JSON.stringify([edge.source, edge.target]))).map(edge => ({ ...edge, depth: "full" as const })), ...references.filter(edge => !edge.excluded)];
}

/** Every canvas follow-up uses explicit graph evidence, even without custom edges. */
export function graphContextTargets(turns: readonly NativeTurn[]): string[] {
  return turns.map(turnKey);
}

export function validateNativeReferences(nodeIds: readonly string[], structural: readonly { source: string; target: string }[], references: readonly NativeReference[]): void {
  if (references.length > 2000) throw new Error("Reference limit exceeded");
  const known = new Set(nodeIds), identities = new Set<string>();
  for (const edge of references) {
    if (!known.has(edge.source) || !known.has(edge.target)) throw new Error("Reference source or target unavailable");
    if (edge.source === edge.target) throw new Error("Self reference is not allowed");
    const identity = JSON.stringify([edge.source, edge.target]);
    if (identities.has(identity)) throw new Error("Duplicate reference");
    identities.add(identity);
  }
  const outgoing = new Map<string, string[]>();
  for (const edge of contextEdges(structural, references)) {
    if (!known.has(edge.source) || !known.has(edge.target)) continue;
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge.target]);
  }
  const indegrees = new Map(nodeIds.map(id => [id, 0]));
  for (const targets of outgoing.values()) for (const target of targets) indegrees.set(target, indegrees.get(target)! + 1);
  const queue = nodeIds.filter(id => indegrees.get(id) === 0);
  let visited = 0;
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index]!; visited++;
    for (const target of outgoing.get(id) ?? []) {
      const remaining = indegrees.get(target)! - 1;
      indegrees.set(target, remaining);
      if (!remaining) queue.push(target);
    }
  }
  if (visited !== known.size) throw new Error("Context references must not create a cycle");
}

export function selectNativeContext(turns: readonly NativeTurn[], structural: readonly { source: string; target: string }[], references: readonly NativeReference[], targetId: string): string[] {
  return selectNativeDraftContext(turns, structural, references, [{ source: targetId, depth: "full", excluded: false }]);
}

/** Unsent nodes have incoming sources, not a fabricated native session/message. */
export function selectNativeDraftContext(turns: readonly NativeTurn[], structural: readonly { source: string; target: string }[], references: readonly NativeReference[], sources: readonly Omit<NativeReference, "target">[]): string[] {
  const byId = new Map(turns.map(turn => [turnKey(turn), turn]));
  validateNativeReferences([...byId.keys()], structural, references);
  if (sources.length > 16 || new Set(sources.map(source => source.source)).size !== sources.length) throw new Error("Invalid draft context sources");
  if (sources.some(source => !byId.has(source.source))) throw new Error("Node source no longer exists");
  const selected = new Set<string>(), expanded = new Set<string>();
  const edges = contextEdges(structural, references);
  const visit = (id: string, full: boolean) => {
    selected.add(id);
    if (!full || expanded.has(id)) return;
    expanded.add(id);
    for (const edge of edges.filter(edge => edge.target === id)) visit(edge.source, edge.depth === "full");
  };
  for (const source of sources) if (!source.excluded) visit(source.source, source.depth === "full");
  const ordered: string[] = [], emitted = new Set<string>();
  const emit = (id: string) => {
    if (emitted.has(id) || !selected.has(id)) return;
    for (const edge of edges.filter(edge => edge.target === id)) emit(edge.source);
    emitted.add(id); ordered.push(id);
  };
  for (const id of selected) emit(id);
  return ordered;
}

export interface NativeAttachmentEvidence { id: string; name: string; text: string; revision: string; truncated: boolean }
export function compileNativeContext(turns: readonly NativeTurn[], structural: readonly { source: string; target: string }[], references: readonly NativeReference[], targetId: string, attachments?: ReadonlyMap<string, NativeAttachmentEvidence>): { text: string; nodeIds: string[] } {
  const ordered = selectNativeContext(turns, structural, references, targetId);
  return compileSelectedNativeContext(turns, ordered, attachments);
}

export function compileNativeDraftContext(turns: readonly NativeTurn[], structural: readonly { source: string; target: string }[], references: readonly NativeReference[], sources: readonly Omit<NativeReference, "target">[], attachments?: ReadonlyMap<string, NativeAttachmentEvidence>): { text: string; nodeIds: string[] } {
  return compileSelectedNativeContext(turns, selectNativeDraftContext(turns, structural, references, sources), attachments);
}

function compileSelectedNativeContext(turns: readonly NativeTurn[], ordered: readonly string[], attachments?: ReadonlyMap<string, NativeAttachmentEvidence>): { text: string; nodeIds: string[] } {
  const byId = new Map(turns.map(turn => [turnKey(turn), turn]));
  const text = ordered.map(id => {
    const turn = byId.get(id)!;
    if (turn.truncated || turn.running) throw new Error("Node evidence is incomplete");
    const materials = (turn.attachments ?? []).map(attachment => {
      const evidence = attachments?.get(JSON.stringify([turn.sessionId, turn.id, attachment.id]));
      if (!evidence) throw new Error("Native attachment context is not available yet; file contents cannot be silently omitted");
      if (evidence.id !== attachment.id || evidence.name !== attachment.name || !/^[0-9a-f]{64}$/.test(evidence.revision) || evidence.truncated || !evidence.text.trim()) throw new Error("Native attachment evidence is incomplete or changed");
      return `Material: ${evidence.name}\nSource revision: ${evidence.revision}\n${evidence.text}`;
    });
    const tools = turn.toolEvidence?.map(evidence => `Tool evidence (${evidence.messageId}):\n${evidence.text}`).join("\n\n");
    return `Question:\n${turn.question}\n\nAnswer:\n${turn.answer}${tools ? "\n\n" + tools : ""}${materials.length ? "\n\n" + materials.join("\n\n") : ""}`;
  }).join("\n\n---\n\n");
  if (text.length > 40000) throw new Error("Node context exceeds budget");
  return { text, nodeIds: [...ordered] };
}
