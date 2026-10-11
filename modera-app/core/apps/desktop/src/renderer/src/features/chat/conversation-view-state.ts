import type { ChatMessage, ConversationViewState } from "@modera/contracts";
import {
  displayMessageContent,
  displayModel,
} from "../../../../shared/conversation-identity";

/** A bounded display projection, never reused as model history. */
export function conversationViewState(
  sessionId: string,
  messages: readonly ChatMessage[],
  live?: { text: string; thinking: string; runId: string },
  run?: ConversationViewState["run"],
  actor?: ConversationViewState["actor"],
): ConversationViewState {
  let remaining = 2000000;
  const visible = messages
    .filter((message) => ["user", "assistant", "tool"].includes(message.role))
    .slice(-1000);
  const projected = visible.map((message) => {
    const content = displayMessageContent(message);
    const text = content.slice(0, Math.min(100000, remaining));
    remaining -= text.length;
    const model =
      message.role === "assistant"
        ? displayModel(message.metrics?.model)
        : undefined;
    return {
      id: message.id,
      role: message.role as "user" | "assistant" | "tool",
      text,
      ...(model ? { model } : {}),
      ...(message.outcome ? { outcome: message.outcome } : {}),
      ...(text.length < content.length ? { truncated: true } : {}),
    };
  });
  const runModel = displayModel(run?.model);
  return {
    sessionId,
    messages: projected,
    omittedMessages:
      messages.filter((message) =>
        ["user", "assistant", "tool"].includes(message.role),
      ).length - visible.length,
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
            text: live.text.slice(0, 100000),
            thinking: live.thinking.slice(0, 100000),
            runId: live.runId,
          },
        }
      : {}),
  };
}
