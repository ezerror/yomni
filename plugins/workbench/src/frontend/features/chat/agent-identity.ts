import type { ConversationWorkflowSnapshot as Conversation } from "@anypal/contracts/conversation-workflow";

import type { AgentIdentityProps } from "@anypal/ui";

export function conversationAgentIdentity(
  conversation: Conversation | null | undefined,
  zh: boolean,
): AgentIdentityProps | undefined {
  if (conversation?.delegationSource)
    return {
      name: conversation.delegationSource.agentName,
      icon: conversation.delegationSource.agentIcon ?? "bot",
      role: zh ? "子智能体" : "Subagent",
    };
  const binding = conversation?.executionBinding;
  if (!binding) return undefined;
  return {
    name: binding.name,
    icon: binding.icon ?? (binding.kind === "team" ? "users" : "bot"),
    role: binding.kind === "team" ? (zh ? "协调者" : "Coordinator") : undefined,
  };
}
