import type { ChatMessage } from "@modera/contracts";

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
  if (content.length > 100000)
    throw new Error("Edited compiled input exceeds context budget");
  return { content, contextInput };
}
