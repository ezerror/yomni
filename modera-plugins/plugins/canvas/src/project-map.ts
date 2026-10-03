import { nativeTurns, type NativeTranscript, type NativeTurn } from "./native-turns";

export const turnKey = (turn: Pick<NativeTurn, "sessionId" | "id">) => `${turn.sessionId}:${turn.id}`;
export function projectMap(transcripts: readonly NativeTranscript[], current?: NativeTranscript) {
  const sessions = new Map(transcripts.map(transcript => [transcript.sessionId, transcript]));
  if (current?.sessionId) {
    const saved = sessions.get(current.sessionId);
    sessions.set(current.sessionId, { ...saved, ...current, messages: current.messages.map(message => {
      const attachments = message.attachments ?? saved?.messages.find(item => item.id === message.id)?.attachments;
      const model = message.model ?? saved?.messages.find(item => item.id === message.id)?.model;
      return { ...message, ...(model ? { model } : {}), ...(attachments?.length ? { attachments } : {}) };
    }) });
  }
  const turns: NativeTurn[] = [], edges: { id: string; source: string; target: string; branch: boolean }[] = [];
  const positions = new Map<string, { x: number; y: number }>();
  let laneX = 80;
  for (const transcript of sessions.values()) {
    const inherited = new Set(transcript.branchedFrom?.inheritedUserMessageIds ?? []);
    const chain = nativeTurns(transcript).filter(turn => !inherited.has(turn.id));
    let rowY = 80;
    for (const [index, turn] of chain.entries()) {
      turns.push(turn);
      positions.set(turnKey(turn), { x: laneX, y: rowY });
      rowY += Math.max(440, (turn.attachments?.length ?? 0) * 190);
      if (index) {
        const source = turnKey(chain[index - 1]!), target = turnKey(turn);
        edges.push({ id: `${source}>${target}`, source, target, branch: false });
      }
    }
    laneX += chain.some(turn => turn.attachments?.length) ? 780 : 430;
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
      let rowY = parentPosition.y + Math.max(440, (parent.attachments?.length ?? 0) * 190);
      turns.filter(turn => turn.sessionId === first.sessionId).forEach(turn => {
        positions.set(turnKey(turn), { x: laneX, y: rowY });
        rowY += Math.max(440, (turn.attachments?.length ?? 0) * 190);
      });
    }
  }
  return { turns, edges, positions };
}
