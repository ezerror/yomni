import type { Conversation, SessionId, ToolContext } from "@anypal/contracts";

/** Delegated workers share their root conversation's browser presentation. */
export async function conversationPageContext(
  context: ToolContext,
  get: (id: SessionId) => Promise<Conversation | null | undefined>,
): Promise<ToolContext> {
  if (!context.sessionId) return context;
  const visited = new Set<string>();
  let sessionId = context.sessionId;
  for (;;) {
    context.signal.throwIfAborted();
    if (visited.has(sessionId)) throw new Error("Invalid conversation lineage");
    visited.add(sessionId);
    const conversation = await get(sessionId as SessionId);
    context.signal.throwIfAborted();
    if (
      !conversation ||
      conversation.deletedAt ||
      conversation.projectId !== context.projectId
    )
      throw new Error("Browser conversation scope mismatch");
    const parent = conversation.delegationSource?.parentSessionId;
    if (!parent) return { ...context, sessionId };
    sessionId = parent;
  }
}
