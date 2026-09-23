import type {
  ChatMessage,
  CompletedRunObservation,
} from "@modera/contracts";

/** Only the initiating user message and subsequently persisted messages belong to this run. */
export function buildRunObservation(
  scope: Pick<
    CompletedRunObservation,
    "projectId" | "sessionId" | "runId" | "profileId" | "reasoningEffort"
  >,
  messages: readonly ChatMessage[],
  startMessageId: string,
): CompletedRunObservation | undefined {
  const start = messages.findIndex((message) => message.id === startMessageId);
  if (start < 0) return undefined;
  const current = messages
    .slice(start)
    .filter((message) => message.role !== "system");
  const terminal = [...current]
    .reverse()
    .find((message) => message.role === "assistant" && message.metrics);
  const selected: CompletedRunObservation["messages"][number][] = [];
  let budget = 12000;
  for (const message of current) {
    if (selected.length >= 40 || budget < 200) break;
    const text = message.content.slice(0, Math.min(2000, budget - 200));
    const item = {
      id: message.id,
      role: message.role,
      text,
      ...(message.role === "tool" && message.toolProvenance
        ? { toolProvenance: message.toolProvenance }
        : {}),
      ...(text.length < message.content.length ? { truncated: true } : {}),
    };
    const cost = JSON.stringify(item).length;
    if (cost > budget) break;
    selected.push(item);
    budget -= cost;
  }
  return {
    ...scope,
    ...(terminal?.createdAt ? { completedAt: terminal.createdAt } : {}),
    ...(terminal?.metrics ? { metrics: terminal.metrics } : {}),
    ...(terminal?.outcome ? { outcome: terminal.outcome } : {}),
    messages: selected,
    truncated:
      selected.length < current.length ||
      selected.some((message) => message.truncated),
  };
}
