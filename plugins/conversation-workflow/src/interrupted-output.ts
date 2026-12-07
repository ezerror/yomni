import type { ConversationWorkflowSnapshot as Conversation } from "@yomni/contracts/conversation-workflow";
import { runInterruption } from "@yomni/contracts/conversation-workflow";
import type { ChatMessage, SessionEvent } from "@yomni/contracts";

export function canArchiveInterruptedOutput(conversation: Conversation): boolean {
  return conversation.run?.phase === "model" && !conversation.toolExecution;
}

/** Rebuild this model draft from committed events, without replaying tools or saved turns. */
export function restoreInterruptedDraft(
  conversation: Conversation,
  events: readonly SessionEvent[],
): Conversation {
  const run = conversation.run;
  if (!run || !canArchiveInterruptedOutput(conversation)) return conversation;

  const content: string[] = [];
  const thinking: string[] = [];
  const projected = new Set<string>();
  for (const event of events) {
    if (event.sessionId !== conversation.id || event.runId !== run.runId)
      continue;
    const payload = event.payload as Record<string, unknown> | null;
    if (
      !payload ||
      payload.sessionId !== event.sessionId ||
      payload.runId !== event.runId ||
      payload.type !== event.type
    )
      continue;

    if (event.source === "kernel" && event.type === "run.step.saved") {
      if (!Array.isArray(payload.messages)) continue;
      for (const message of payload.messages)
        if (message && typeof message.id === "string") projected.add(message.id);
      if (payload.preserveDraft !== true) {
        content.length = 0;
        thinking.length = 0;
      }
    } else if (event.source === "model" && typeof payload.delta === "string") {
      if (event.type === "model.text.delta") content.push(payload.delta);
      if (event.type === "model.thinking.delta") thinking.push(payload.delta);
    }
  }

  const journalContent = content.join("");
  const journalThinking = thinking.join("");
  if (!journalContent && !journalThinking) return conversation;

  const start = conversation.messages.findIndex(
    (message) => message.id === run.startMessageId,
  );
  // A crash can leave the history append durable while its projection event is still pending.
  if (
    start !== -1 &&
    conversation.messages.slice(start + 1).some(
      (message) =>
        message.role === "assistant" &&
        !projected.has(message.id) &&
        message.content === journalContent &&
        (message.thinking ?? "") === journalThinking,
    )
  )
    return conversation;

  return {
    ...conversation,
    run: {
      ...run,
      ...(journalContent && journalContent.startsWith(run.content ?? "")
        ? { content: journalContent }
        : {}),
      ...(journalThinking && journalThinking.startsWith(run.thinking ?? "")
        ? { thinking: journalThinking }
        : {}),
    },
  };
}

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
    !canArchiveInterruptedOutput(conversation) ||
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
      sourceRunId: run.runId,
      role: "assistant",
      content: run.content ?? "",
      ...(run.thinking ? { thinking: run.thinking } : {}),
      ...(run.metrics ? { metrics: run.metrics } : {}),
      createdAt: run.updatedAt,
      outcome: "failed",
    },
  ];
}

export function preserveRunInterruption(
  conversation: Conversation,
  history: readonly ChatMessage[],
): readonly ChatMessage[] {
  const run = conversation.run;
  const interruption = runInterruption(run);
  if (!run || !interruption) return history;
  const id = `run-interruption-${run.runId}`;
  if (history.some((message) => message.id === id)) return history;
  return [...history, {
    id,
    role: "system",
    content: "",
    createdAt: run.updatedAt,
    runInterruption: interruption,
  }];
}
