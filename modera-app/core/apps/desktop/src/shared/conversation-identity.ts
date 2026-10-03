import type { Conversation, ConversationActor } from "@modera/contracts";

export function displayModel(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() && value.length <= 400 ? value.trim() : undefined;
}

export function conversationActor(source: Pick<Conversation, "delegateExecution" | "delegationSource">): ConversationActor | undefined {
  const name = source.delegationSource?.agentName ?? source.delegateExecution?.roleName;
  if (typeof name !== "string" || !name.trim()) return undefined;
  return { name: name.trim().slice(0, 200), kind: source.delegationSource ? "delegate" : "role" };
}
