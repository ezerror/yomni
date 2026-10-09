import type { ChatMessage } from "@modera/contracts";
/** Match only newly committed messages; never change persisted message IDs. */
export function committedDraft(
  draft: ChatMessage | undefined,
  previousIds: ReadonlySet<string>,
  steps: readonly ChatMessage[],
): ChatMessage | undefined {
  if (!draft || (!draft.content && !draft.thinking && !draft.toolCalls?.length))
    return;
  return steps.find(
    (message) =>
      message.role === "assistant" &&
      !previousIds.has(message.id) &&
      (!draft.content || message.content.startsWith(draft.content)) &&
      (!draft.thinking || message.thinking?.startsWith(draft.thinking)) &&
      (!draft.toolCalls?.length ||
        draft.toolCalls.every((call) =>
          message.toolCalls?.some((saved) => saved.id === call.id),
        )),
  );
}
