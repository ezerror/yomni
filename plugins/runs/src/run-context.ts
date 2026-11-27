import type { ChatMessage } from "./domain";

export function cancellationReceiptId(runId: string): string {
  return `run-cancelled-${runId}`;
}

/** Select model input without deleting or rewriting the native transcript. */
export function selectRunContext(messages: readonly ChatMessage[]): {
  messages: readonly ChatMessage[];
  compiled: boolean;
} {
  let index = messages.length - 1;
  while (index >= 0 && messages[index]!.role !== "user") index--;
  const compiled = index >= 0 && messages[index]!.contextMode === "compiled";
  const history = compiled ? messages.slice(index) : messages;
  return {
    messages: history.filter(
      (message) =>
        !(
          message.sourceRunId &&
          message.outcome === "cancelled" &&
          message.id === cancellationReceiptId(message.sourceRunId)
        ),
    ),
    compiled,
  };
}
