import type { SessionId } from "@anypal/contracts";
import type { ConversationWorkflowSnapshot as Conversation } from "@anypal/contracts/conversation-workflow";

/** Resolve only recorded branch ancestry carrying this inherited text. */
export async function inheritedConversationOrigins(
  current: Conversation,
  text: string,
  get: (id: SessionId) => Promise<Conversation | null>,
): Promise<string[]> {
  const origins: string[] = [];
  const visited = new Set<string>([current.id]);
  let count = current.messages.length;
  for (let depth = 0; depth < 64; depth++) {
    const branch = current.branchedFrom;
    if (!branch || visited.has(branch.sessionId)) break;
    count = Math.min(count, branch.inheritedMessageCount ?? 0);
    const ids = branch.inheritedMessageIds
      ? new Set(branch.inheritedMessageIds)
      : undefined;
    if (
      !current.messages
        .slice(0, count)
        .some(
          (message) =>
            (!ids || ids.has(message.id)) &&
            message.role === "assistant" &&
            message.content.includes(text),
        )
    )
      break;
    const source = await get(branch.sessionId);
    if (source && source.projectId !== current.projectId) break;
    origins.push(branch.sessionId);
    visited.add(branch.sessionId);
    if (!source) break;
    current = source;
  }
  return origins;
}
