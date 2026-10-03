export interface NativeAttachment { id: string; name: string; mimeType: string; size: number; previewText?: string }
export interface NativeTranscript {
  branchedFrom?: { sessionId: string; messageId: string; inheritedUserMessageIds: readonly string[] };
  sessionId: string;
  messages: readonly { id: string; role: "user" | "assistant" | "tool"; text: string; truncated?: boolean; attachments?: readonly NativeAttachment[] }[];
  live?: { text: string; thinking: string; runId: string };
  omittedMessages: number;
}
export interface NativeTurn {
  id: string; sessionId: string; question: string; answer: string; messageIds: string[];
  running: boolean; truncated: boolean;
  thinking?: string;
  attachments?: readonly NativeAttachment[];
}

/** Compact label only; never replace the full question used by native context compilation. */
export function nativeTurnTitle(turn: Pick<NativeTurn, "question">): string {
  return (turn.question.trim().split(/\r?\n/, 1)[0] ?? "").slice(0, 200);
}

/** Ephemeral projection only: the transcript remains owned by the host. */
export function nativeTurns(transcript: NativeTranscript): NativeTurn[] {
  const turns: NativeTurn[] = [];
  let current: NativeTurn | undefined;
  for (const message of transcript.messages) {
    if (message.role === "user") {
      current = { id: message.id, sessionId: transcript.sessionId, question: message.text, answer: "", messageIds: [message.id], running: false, truncated: !!message.truncated };
      if (message.attachments?.length) current.attachments = message.attachments;
      turns.push(current);
    } else if (current) {
      current.messageIds.push(message.id);
      if (message.role === "assistant" && message.text) current.answer += `${current.answer ? "\n\n" : ""}${message.text}`;
      current.truncated ||= !!message.truncated;
    }
  }
  if (current && transcript.live) { current.running = true; current.thinking = transcript.live.thinking; current.answer += `${current.answer ? "\n\n" : ""}${transcript.live.text}`; }
  return turns;
}
