import type { ConversationWorkflowSnapshot as Conversation } from "@anypal/contracts/conversation-workflow";
import type { ChatMessage } from "@anypal/contracts";

/** Preserve only a text draft, never reinterpret pending tool arguments as text. */
export function archiveInterruptedOutput(
  conversation: Conversation,
): readonly ChatMessage[] {
  const run = conversation.run;
  if (
    !run ||
    ![
      "starting",
      "running",
      "pause-requested",
      "paused",
      "interrupted",
    ].includes(run.status) ||
    run.phase !== "model" ||
    conversation.toolExecution ||
    (!run.content && !run.thinking)
  )
    return conversation.messages;
  const id = `interrupted-${run.runId}`;
  const last = conversation.messages.at(-1);
  if (
    conversation.messages.some((message) => message.id === id) ||
    (last?.role === "assistant" &&
      last.content === (run.content ?? "") &&
      (last.thinking ?? "") === (run.thinking ?? ""))
  )
    return conversation.messages;
  return [
    ...conversation.messages,
    {
      id,
      role: "assistant",
      content: run.content ?? "",
      ...(run.thinking ? { thinking: run.thinking } : {}),
      ...(run.metrics ? { metrics: run.metrics } : {}),
      createdAt: run.updatedAt,
      outcome: "failed",
    },
  ];
}
