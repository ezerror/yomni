import type { ConversationWorkflowSnapshot as Conversation } from "@anypal/contracts/conversation-workflow";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  ChatMessage,
  RunId,
  ToolExecutionCheckpoint,
} from "@anypal/contracts";

export type { ToolExecutionUpdate } from "@anypal/contracts/conversation-workflow";
import type { ToolExecutionUpdate } from "@anypal/contracts/conversation-workflow";

export function updateToolExecution(
  current: Conversation,
  runId: RunId,
  update: ToolExecutionUpdate,
): Conversation {
  let checkpoint = current.toolExecution;
  if (update.type === "prepared") {
    const calls = update.assistant.toolCalls ?? [];
    if (
      checkpoint ||
      update.assistant.role !== "assistant" ||
      !calls.length ||
      new Set(calls.map((call) => call.id)).size !== calls.length ||
      calls.some((call) => !call.id) ||
      current.messages.some((message) => message.id === update.assistant.id)
    )
      throw new Error("Invalid tool execution preparation");
    checkpoint = {
      version: 1,
      runId,
      assistant: update.assistant,
      dispatched: [],
      results: [],
    };
  } else {
    if (!checkpoint || checkpoint.runId !== runId)
      throw new Error("Tool execution checkpoint is unavailable");
    const callId =
      update.type === "dispatched" ? update.callId : update.message.toolCallId;
    if (!checkpoint.assistant.toolCalls?.some((call) => call.id === callId))
      throw new Error("Tool execution call does not match checkpoint");
    if (update.type === "dispatched") {
      if (checkpoint.dispatched.includes(update.callId))
        throw new Error("Tool call already dispatched");
      checkpoint = {
        ...checkpoint,
        dispatched: [...checkpoint.dispatched, update.callId],
      };
    } else {
      if (
        update.message.role !== "tool" ||
        !checkpoint.dispatched.includes(callId!) ||
        checkpoint.results.some((message) => message.toolCallId === callId)
      )
        throw new Error("Invalid tool execution result");
      checkpoint = {
        ...checkpoint,
        results: [...checkpoint.results, update.message],
      };
    }
  }
  return { ...current, toolExecution: checkpoint };
}

/** Validate a complete tool group before staging checkpoint removal. */
export function commitToolExecution(
  current: Conversation,
  messages: readonly ChatMessage[],
): Conversation {
  const checkpoint = current.toolExecution;
  if (!checkpoint) return current;
  const expected = orderedResults(checkpoint);
  if (
    messages.length !== expected.length + 1 ||
    messages[0]?.id !== checkpoint.assistant.id ||
    !samePersistedMessage(messages[0], checkpoint.assistant) ||
    expected.some(
      (result, index) =>
        !result || !samePersistedMessage(result, messages[index + 1]),
    )
  )
    throw new Error("Incomplete tool execution commit");
  const { toolExecution: _, ...rest } = current;
  return rest;
}

/** JSON storage omits undefined fields and schema parsing can reorder object keys. */
function samePersistedMessage(
  left: ChatMessage | undefined,
  right: ChatMessage | undefined,
): boolean {
  return (
    !!left &&
    !!right &&
    isDeepStrictEqual(
      JSON.parse(JSON.stringify(left)),
      JSON.parse(JSON.stringify(right)),
    )
  );
}

export function recoverToolExecution(
  current: Conversation,
  preview?: { resultId(callId: string): string; createdAt: string },
): Conversation {
  const checkpoint = current.toolExecution;
  if (!checkpoint) return current;
  if (checkpoint.version !== 1 || !checkpoint.assistant.toolCalls?.length)
    throw new Error("Invalid persisted tool execution checkpoint");
  const messages: ChatMessage[] = [checkpoint.assistant];
  const saved = orderedResults(checkpoint);
  for (const [index, call] of checkpoint.assistant.toolCalls.entries()) {
    const result = saved[index];
    const uncertain = checkpoint.dispatched.includes(call.id);
    messages.push(
      result ?? {
        id: preview?.resultId(call.id) ?? randomUUID(),
        role: "tool",
        toolCallId: call.id,
        createdAt: preview?.createdAt ?? new Date().toISOString(),
        content: JSON.stringify({
          error: {
            code: uncertain ? "EXECUTION_UNKNOWN" : "EXECUTION_NOT_STARTED",
            message: uncertain
              ? "The previous run stopped after dispatch but before saving this result. The operation may already have taken effect. Do not repeat it blindly; inspect current state and ask the user when the outcome cannot be verified."
              : "The previous run stopped before dispatching this call. This call was not executed.",
            retryable: false,
          },
        }),
      },
    );
  }
  // A previously prepared group must be acknowledged before rebuilding an interrupted round.
  if (
    current.messages.some((message) => message.id === checkpoint.assistant.id)
  )
    throw new Error("Tool execution history conflicts with checkpoint");
  const { toolExecution: _, ...rest } = current;
  return {
    ...rest,
    messages: [...current.messages, ...messages],
    updatedAt: preview?.createdAt ?? new Date().toISOString(),
  };
}

function orderedResults(
  checkpoint: ToolExecutionCheckpoint,
): readonly (ChatMessage | undefined)[] {
  return (checkpoint.assistant.toolCalls ?? []).map((call) =>
    checkpoint.results.find((result) => result.toolCallId === call.id),
  );
}
