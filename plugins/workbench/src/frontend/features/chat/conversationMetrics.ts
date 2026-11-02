import type { ConversationWorkflowSnapshot as Conversation } from "@anypal/contracts/conversation-workflow";
import type { RunMetrics } from "@anypal/contracts";

export function conversationMetrics(
  conversation: Conversation | null,
): RunMetrics | null {
  const values =
    conversation?.messages.flatMap((message) =>
      message.metrics ? [message.metrics] : [],
    ) ?? [];
  const last = values.at(-1);
  if (!last) return null;
  return {
    ...last,
    durationMs: values.reduce((sum, item) => sum + item.durationMs, 0),
    usageSource: values.some((item) => item.usageSource === "estimate")
      ? "estimate"
      : "provider",
    usage: {
      inputTokens: values.reduce(
        (sum, item) => sum + item.usage.inputTokens,
        0,
      ),
      outputTokens: values.reduce(
        (sum, item) => sum + item.usage.outputTokens,
        0,
      ),
      cacheReadTokens: values.reduce(
        (sum, item) => sum + (item.usage.cacheReadTokens ?? 0),
        0,
      ),
      cacheWriteTokens: values.reduce(
        (sum, item) => sum + (item.usage.cacheWriteTokens ?? 0),
        0,
      ),
      ...(values.some((item) => item.usage.reasoningTokens !== undefined)
        ? {
            reasoningTokens: values.reduce(
              (sum, item) => sum + (item.usage.reasoningTokens ?? 0),
              0,
            ),
          }
        : {}),
    },
  };
}
