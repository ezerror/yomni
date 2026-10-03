import type { ChatMessage, ConversationViewState } from "@modera/contracts";

/** A bounded display projection, never reused as model history. */
export function conversationViewState(sessionId: string, messages: readonly ChatMessage[], live?: { text: string; thinking: string; runId: string }, run?: ConversationViewState["run"]): ConversationViewState {
  let remaining = 2000000;
  const visible = messages.filter(message => ["user", "assistant", "tool"].includes(message.role)).slice(-1000);
  const projected = visible.map(message => {
    const text = message.content.slice(0, Math.min(100000, remaining));
    remaining -= text.length;
    return { id: message.id, role: message.role as "user" | "assistant" | "tool", text, ...(message.outcome ? { outcome: message.outcome } : {}), ...(text.length < message.content.length ? { truncated: true } : {}) };
  });
  return { sessionId, messages: projected, omittedMessages: messages.filter(message => ["user", "assistant", "tool"].includes(message.role)).length - visible.length,
    ...(run?.startMessageId ? { run: { startMessageId: run.startMessageId, status: run.status } } : {}),
    ...(live ? { live: { text: live.text.slice(0, 100000), thinking: live.thinking.slice(0, 100000), runId: live.runId } } : {}) };
}
