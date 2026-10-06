import type { NativeTurn } from "./native-turns";
import { turnKey } from "./project-map";

export function nativeSelectionSources(ids: readonly string[], turns: readonly NativeTurn[], locked: ReadonlySet<string>) {
  const unique = [...new Set(ids)];
  if (unique.length < 2 || unique.length > 16) throw new Error("Select between 2 and 16 conversation nodes");
  return unique.map(id => {
    const turn = turns.find(item => turnKey(item) === id);
    if (!turn) throw new Error("Select conversation nodes only");
    if (turn.running || locked.has(id)) throw new Error("Wait for the selected nodes to finish");
    return { sessionId: turn.sessionId, messageId: turn.id };
  });
}
