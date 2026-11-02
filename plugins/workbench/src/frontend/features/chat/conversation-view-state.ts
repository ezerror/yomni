import type { ChatMessage, ConversationViewState } from "@anypal/contracts";
import {
  displayMessageContent,
  displayModel,
} from "@anypal/plugin-sdk/conversation-content";

/** Display projection, never reused as model history. */
export function conversationViewState(
  sessionId: string,
  messages: readonly ChatMessage[],
  live?: { text: string; thinking: string; runId: string },
  run?: ConversationViewState["run"],
  actor?: ConversationViewState["actor"],
): ConversationViewState {
  const visible = messages.filter((message) =>
    ["user", "assistant", "tool"].includes(message.role),
  );
  const projected = visible.map((message) => {
    const content = displayMessageContent(message);
    const model =
      message.role === "assistant"
        ? displayModel(message.metrics?.model)
        : undefined;
    return {
      id: message.id,
      role: message.role as "user" | "assistant" | "tool",
      text: content,
      ...(model ? { model } : {}),
      ...(message.outcome ? { outcome: message.outcome } : {}),
    };
  });
  const runModel = displayModel(run?.model);
  return {
    sessionId,
    messages: projected,
    omittedMessages: 0,
    ...(actor ? { actor } : {}),
    ...(run?.startMessageId
      ? {
          run: {
            startMessageId: run.startMessageId,
            status: run.status,
            ...(runModel ? { model: runModel } : {}),
          },
        }
      : {}),
    ...(live
      ? {
          live: {
            text: live.text,
            thinking: live.thinking,
            runId: live.runId,
          },
        }
      : {}),
  };
}
