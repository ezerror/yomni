import type { ChatMessage } from "@modera/contracts";

/** Select model input without deleting or rewriting the native transcript. */
export function selectRunContext(messages: readonly ChatMessage[]): {
  messages: readonly ChatMessage[];
  compiled: boolean;
} {
  let index = messages.length - 1;
  while (index >= 0 && messages[index]!.role !== "user") index--;
  const compiled = index >= 0 && messages[index]!.contextMode === "compiled";
  return { messages: compiled ? messages.slice(index) : messages, compiled };
}
