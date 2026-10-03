export interface NativeAttachment { id: string; name: string; mimeType: string; size: number; previewText?: string }
export interface NativeTranscript {
  run?: { startMessageId?: string; status: "starting" | "running" | "pause-requested" | "paused" | "completed" | "cancelled" | "failed" | "interrupted" };
  branchedFrom?: { sessionId: string; messageId: string; inheritedUserMessageIds: readonly string[] };
  sessionId: string;
  messages: readonly { id: string; role: "user" | "assistant" | "tool"; text: string; outcome?: "completed" | "cancelled" | "failed"; truncated?: boolean; attachments?: readonly NativeAttachment[] }[];
  live?: { text: string; thinking: string; runId: string };
  omittedMessages: number;
}
export interface NativeTurn {
  id: string; sessionId: string; question: string; answer: string; messageIds: string[];
  running: boolean; truncated: boolean;
  outcome?: "completed" | "cancelled" | "failed" | "interrupted" | "paused";
  thinking?: string;
  attachments?: readonly NativeAttachment[];
}

/** Compact label only; never replace the full question used by native context compilation. */
export function nativeTurnTitle(turn: Pick<NativeTurn, "question"> & Pick<Partial<NativeTurn>, "attachments">): string {
  const question = turn.question.trim().split(/\r?\n/, 1)[0] ?? "";
  return (question || turn.attachments?.map(attachment => attachment.name).join(", ") || "").slice(0, 200);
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
      if (message.role === "assistant" && message.outcome) current.outcome = message.outcome;
      current.truncated ||= !!message.truncated;
    }
  }
  const runTurn = transcript.run?.startMessageId ? turns.find(turn => turn.id === transcript.run!.startMessageId) : undefined;
  if (runTurn && transcript.run && ["completed", "cancelled", "failed", "interrupted", "paused"].includes(transcript.run.status)) runTurn.outcome = transcript.run.status as NonNullable<NativeTurn["outcome"]>;
  if (current && transcript.live) { current.running = true; current.thinking = transcript.live.thinking; current.answer += `${current.answer ? "\n\n" : ""}${transcript.live.text}`; }
  return turns;
}
