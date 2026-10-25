import type {
  ChatMessage,
  Conversation,
  ConversationActor,
} from "@anypal/contracts";

/** Display the user's intent, not the compiled model payload kept in native history. */
export function displayMessageContent(
  message: Pick<
    ChatMessage,
    "role" | "content" | "contextMode" | "contextInput"
  >,
): string {
  return message.role === "user" &&
    message.contextMode === "compiled" &&
    message.contextInput !== undefined
    ? message.contextInput
    : message.content;
}

export function displayModel(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() && value.length <= 400
    ? value.trim()
    : undefined;
}

export function conversationActor(
  source: Pick<Conversation, "delegateExecution" | "delegationSource">,
): ConversationActor | undefined {
  const name =
    source.delegationSource?.agentName ?? source.delegateExecution?.roleName;
  if (typeof name !== "string" || !name.trim()) return undefined;
  return {
    name: name.trim().slice(0, 200),
    kind: source.delegationSource ? "delegate" : "role",
  };
}
