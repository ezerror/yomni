import type { PluginContext } from "@anypal/contracts/plugin";
import {
  CONVERSATION_WORKFLOW_QUERY,
  CONVERSATION_WORKFLOW_WRITE,
  CONVERSATION_WORKFLOW_RUNS,
  CONVERSATION_WORKFLOW_QUEUE,
} from "@anypal/contracts/conversation-workflow";
import { conversationWorkflowClient } from "@anypal/plugin-sdk/conversation-workflow";

export const workflowQueryRequirement = {
  ...CONVERSATION_WORKFLOW_QUERY,
  autoBind: true,
};
export const workflowWriteRequirements = {
  workflowWrite: { ...CONVERSATION_WORKFLOW_WRITE, autoBind: true },
  workflowRuns: { ...CONVERSATION_WORKFLOW_RUNS, autoBind: true },
  workflowQueue: { ...CONVERSATION_WORKFLOW_QUEUE, autoBind: true },
};

/** Build only typed projections over this consumer's own declared, generation-pinned handles. */
export function conversationClient(context: PluginContext) {
  const query = context.services?.workflowQuery;
  if (!query)
    throw new Error(
      "Enable the conversation workflow provider before opening conversations",
    );
  return conversationWorkflowClient(
    {
      query,
      ...(context.services?.workflowWrite
        ? { write: context.services.workflowWrite }
        : {}),
      ...(context.services?.workflowRuns
        ? { runs: context.services.workflowRuns }
        : {}),
      ...(context.services?.workflowQueue
        ? { queue: context.services.workflowQueue }
        : {}),
    },
    { signal: context.signal },
  );
}
