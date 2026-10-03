import { nativeTurns, type NativeTranscript, type NativeTurn } from "./native-turns";

export const turnKey = (turn: Pick<NativeTurn, "sessionId" | "id">) => `${turn.sessionId}:${turn.id}`;
export function projectMap(transcripts: readonly NativeTranscript[], current?: NativeTranscript) {
  const sessions = new Map(transcripts.map(transcript => [transcript.sessionId, transcript]));
  if (current?.sessionId) {
    const saved = sessions.get(current.sessionId);
    sessions.set(current.sessionId, { ...saved, ...current });
  }
  const turns: NativeTurn[] = [], edges: { id: string; source: string; target: string; branch: boolean }[] = [];
  const positions = new Map<string, { x: number; y: number }>();
  for (const [lane, transcript] of [...sessions.values()].entries()) {
    const inherited = new Set(transcript.branchedFrom?.inheritedUserMessageIds ?? []);
    const chain = nativeTurns(transcript).filter(turn => !inherited.has(turn.id));
    for (const [index, turn] of chain.entries()) {
      turns.push(turn);
      positions.set(turnKey(turn), { x: 80 + lane * 430, y: 80 + index * 440 });
      if (index) {
        const source = turnKey(chain[index - 1]!), target = turnKey(turn);
        edges.push({ id: `${source}>${target}`, source, target, branch: false });
      }
    }
  }
  for (const transcript of sessions.values()) {
    const origin = transcript.branchedFrom;
    if (!origin) continue;
    const first = turns.find(turn => turn.sessionId === transcript.sessionId);
    const parent = turns.find(turn => turn.sessionId === origin.sessionId && turn.messageIds.includes(origin.messageId));
    if (first && parent) {
      const source = turnKey(parent), target = turnKey(first);
      edges.push({ id: `${source}>${target}`, source, target, branch: true });
      const parentPosition = positions.get(source)!;
      const laneX = positions.get(target)!.x;
      turns.filter(turn => turn.sessionId === first.sessionId).forEach((turn, index) => positions.set(turnKey(turn), { x: laneX, y: parentPosition.y + (index + 1) * 440 }));
    }
  }
  return { turns, edges, positions };
}
