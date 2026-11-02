import type { ConversationWorkflowSnapshot as Conversation } from "@anypal/contracts/conversation-workflow";
import { createHash } from "node:crypto";
import { archiveInterruptedOutput } from "./interrupted-output";
import { recoverToolExecution } from "./tool-execution-checkpoint";
import { HostError } from "./workflow-error";

export function deletionHistory(conversation: Conversation): Conversation {
  if (
    conversation.toolExecution &&
    conversation.run &&
    ["completed", "cancelled", "failed", "interrupted"].includes(
      conversation.run.status,
    )
  ) {
    const checkpoint = conversation.toolExecution;
    if (checkpoint.runId !== conversation.run.runId)
      throw new Error("Tool recovery run mismatch");
    // Deterministic preview IDs ensure confirmation and commit describe the same records.
    return recoverToolExecution(conversation, {
      resultId: (id) =>
        `recovered-${createHash("sha256")
          .update(JSON.stringify([checkpoint.runId, id]))
          .digest("hex")}`,
      createdAt: conversation.run.updatedAt,
    });
  }
  if (
    !conversation.run ||
    !["cancelled", "failed", "interrupted"].includes(conversation.run.status)
  )
    return conversation;
  return {
    ...conversation,
    messages: archiveInterruptedOutput({
      ...conversation,
      run: { ...conversation.run, status: "interrupted" },
    }),
  };
}

export function messageHistoryRevision(conversation: Conversation): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        messages: conversation.messages,
        run: conversation.run,
        toolExecution: conversation.toolExecution,
      }),
    )
    .digest("hex");
}

/** Pure preview: the caller must revalidate this exact set under the session lock. */
export function planMessageDeletion(
  conversation: Conversation,
  messageId: string,
): {
  messageIds: string[];
  attachmentIds: string[];
} {
  const messages = conversation.messages;
  const selected = messages.findIndex((message) => message.id === messageId);
  if (selected < 0)
    throw new HostError(
      "NOT_FOUND",
      "message-deletion",
      "Message unavailable",
      false,
    );
  let start = selected;
  while (
    start >= 0 &&
    (messages[start]!.role !== "user" || messages[start]!.delegationReport)
  )
    start--;
  if (start < 0)
    throw new HostError(
      "NOT_FOUND",
      "message-deletion",
      "Message has no user turn",
      false,
    );
  let end = start + 1;
  while (
    end < messages.length &&
    (messages[end]!.role !== "user" || messages[end]!.delegationReport)
  )
    end++;
  const removed = messages.slice(start, end);
  // Do not split tool pairs, including atypical histories that span user inputs.
  const removedCalls = new Set(
    removed.flatMap(
      (message) => message.toolCalls?.map((call) => call.id) ?? [],
    ),
  );
  const removedResults = new Set(
    removed.flatMap((message) =>
      message.toolCallId ? [message.toolCallId] : [],
    ),
  );
  if (
    [...removedCalls].some((id) => !removedResults.has(id)) ||
    [...removedResults].some((id) => !removedCalls.has(id))
  )
    throw new HostError(
      "INVALID_STATE",
      "message-deletion-tools",
      "Cannot delete an incomplete tool round",
      false,
    );
  const remaining = [
    ...messages.slice(0, start),
    ...messages.slice(end),
    ...(conversation.pendingInputs ?? []),
  ];
  if (
    remaining.some(
      (message) => message.toolCallId && removedCalls.has(message.toolCallId),
    ) ||
    remaining.some((message) =>
      message.toolCalls?.some((call) => removedResults.has(call.id)),
    )
  )
    throw new HostError(
      "INVALID_STATE",
      "message-deletion-tools",
      "Cannot split tool history",
      false,
    );
  const referenced = new Set(
    remaining.flatMap(
      (message) => message.attachments?.map((file) => file.id) ?? [],
    ),
  );
  return {
    messageIds: removed.map((message) => message.id),
    attachmentIds: [
      ...new Set(
        removed.flatMap(
          (message) => message.attachments?.map((file) => file.id) ?? [],
        ),
      ),
    ].filter((id) => !referenced.has(id)),
  };
}
