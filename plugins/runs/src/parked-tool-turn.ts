import { randomUUID } from "node:crypto";
import {
  matchesToolWait,
  type PersistedToolWait,
  type RunSessionSnapshot,
} from "@yomni/contracts/run-state";
import type { ChatMessage, ToolContext } from "./domain";
import type { RunStreamProjector } from "./run-stream-projector";
import type { RunToolExecutors } from "./run-tool-executors";

export const TOOL_WAIT_RECOVERY_ERROR =
  "The pending action could not be restored. Check the workspace and continue when ready.";

export class ParkedToolWaitUnavailable extends Error {
  constructor(cause?: unknown) {
    super(TOOL_WAIT_RECOVERY_ERROR, { cause });
  }
}

export async function restoreParkedToolTurn(
  state: RunSessionSnapshot,
  context: ToolContext,
  lookup: () => Promise<RunSessionSnapshot | null>,
  tools: Pick<RunToolExecutors, "execute" | "completedCall"> | undefined,
  projection: Pick<RunStreamProjector, "accept">,
): Promise<readonly ChatMessage[]> {
  const { toolWait: wait, toolExecution } = state.data;
  const call = toolExecution?.assistant.toolCalls?.find(
    (call) => call.id === wait?.callId,
  );
  if (!wait || !toolExecution || !call || !matchesToolWait(state.data, wait))
    throw new ParkedToolWaitUnavailable();

  let answerAttachments = wait.decision?.type === "answer" ? wait.decision.attachments : undefined;
  let content: string;
  if (wait.decision?.type === "answer") {
    content = JSON.stringify(wait.decision.answer);
  } else if (
    wait.decision?.type === "deny" ||
    wait.decision?.type === "cancel"
  ) {
    content = JSON.stringify({
      error: "PERMISSION_DENIED",
      reason: "user_rejected",
      retryable: false,
      message: "The user declined this action. Continue without it.",
    });
  } else {
    if (wait.decision || !tools) throw new ParkedToolWaitUnavailable();
    try {
      content = await tools.execute(call, context);
      context.signal.throwIfAborted();
      const decided = (await lookup())?.data.toolWait;
      if (!sameDecisionScope(wait, decided) || !decided?.decision)
        throw new ParkedToolWaitUnavailable();
      if (decided.decision.type === "answer") answerAttachments = decided.decision.attachments;
    } catch (error) {
      context.signal.throwIfAborted();
      throw new ParkedToolWaitUnavailable(error);
    }
  }

  const completed = tools?.completedCall(context.sessionId, call.id);
  const result: ChatMessage = {
    id: randomUUID(),
    role: "tool",
    toolCallId: call.id,
    createdAt: new Date().toISOString(),
    content,
    ...(answerAttachments?.length ? { attachments: answerAttachments } : {}),
    ...(completed?.images ? { images: completed.images } : {}),
    ...(completed?.toolProvenance
      ? { toolProvenance: completed.toolProvenance }
      : {}),
  };
  await projection.accept({ type: "tool-finished", message: result });
  const messages = [
    toolExecution.assistant,
    ...toolExecution.assistant.toolCalls!.map((item) =>
      item.id === call.id
        ? result
        : toolExecution.results.find((saved) => saved.toolCallId === item.id)!,
    ),
  ];
  await projection.accept({ type: "messages", messages });
  return messages;
}

function sameDecisionScope(
  original: PersistedToolWait,
  current: PersistedToolWait | undefined,
): boolean {
  return (
    current?.sessionId === original.sessionId &&
    current.runId === original.runId &&
    current.callId === original.callId &&
    current.fingerprint === original.fingerprint &&
    current.source === original.source &&
    current.toolOwner === original.toolOwner
  );
}
