import type {
  ChatMessage,
  Conversation,
  ConversationActor,
} from "@yomni/contracts";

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

/** Native editing changes user intent while retaining the exact original compiled evidence. */
export function editedMessageContent(
  message: Pick<
    ChatMessage,
    "role" | "content" | "contextMode" | "contextInput"
  >,
  input: string,
): { content: string; contextInput?: string } {
  if (
    message.role !== "user" ||
    message.contextMode !== "compiled" ||
    message.contextInput === undefined
  )
    return { content: input };
  const original = message.contextInput.trim();
  let evidence: string;
  if (!original) evidence = message.content ? `\n\n${message.content}` : "";
  else {
    if (
      message.content !== original &&
      !message.content.startsWith(`${original}\n\n`)
    )
      throw new Error("Compiled original input does not match native evidence");
    evidence = message.content.slice(original.length);
  }
  const contextInput = input.trim(),
    content = `${contextInput}${evidence}`.trim();
  return { content, contextInput };
}

export { officeDelivery } from "./conversation-delivery";
