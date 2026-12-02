import type {
  PluginContext,
  ServiceCallContext,
  ServiceCallScope,
  SessionId,
  ToolCall,
} from "@yomni/contracts";
import type {
  AgentToolView,
  AgentToolViewInput,
  AgentToolsApprovalSnapshot,
  AgentToolsPresentation,
} from "@yomni/contracts/agent-tools";
import { CONVERSATION_WORKFLOW_QUERY } from "@yomni/contracts/conversation-workflow";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";

function toolViewNotFound(message: string) {
  return Object.assign(new Error(message), {
    code: "NOT_FOUND",
    source: "tool-presentation",
    retryable: false,
  });
}

export async function toolConversationWorkflow(
  host: PluginContext,
  scope: ServiceCallScope,
) {
  let query = host.services?.workflowQuery;
  if (!query && host.selectService) {
    const providers = (host.catalog?.list() ?? []).flatMap((row) =>
      row.enabled && (row.available || row.demandable)
        ? Object.entries(row.manifest.provides ?? {})
            .filter(
              ([, offer]) =>
                offer.contract === CONVERSATION_WORKFLOW_QUERY.contract &&
                offer.apiVersion === CONVERSATION_WORKFLOW_QUERY.apiVersion &&
                (offer.transport ?? "clone") === "clone",
            )
            .map(([service]) => ({ provider: row.manifest.id, service }))
        : [],
    );
    if (providers.length === 1)
      query = await host.selectService("workflowQuery", providers[0]!, scope);
  }
  return query ? conversationWorkflowClient({ query }, scope) : undefined;
}

/** Composes the current data owner with this owner's live tool and approval records. */
export async function toolView(
  host: PluginContext,
  input: AgentToolViewInput,
  context: ServiceCallContext,
  live: (projectId?: string) => AgentToolsPresentation,
  approvals: () => AgentToolsApprovalSnapshot,
  resolveDeclaredProvider: (name: string, projectId?: string) => Promise<boolean>,
): Promise<AgentToolView> {
  if (
    !input ||
    typeof input.sessionId !== "string" ||
    typeof input.callId !== "string" ||
    !["approval", "result"].includes(input.phase) ||
    typeof input.locale !== "string"
  )
    throw new Error("Choose a conversation tool presentation");
  if (context.sessionId !== input.sessionId)
    throw new Error("Tool presentation scope mismatch");
  const scope = {
    sessionId: input.sessionId,
    ...(context.projectId ? { projectId: context.projectId } : {}),
    signal: context.signal,
  };
  const workflow = await toolConversationWorkflow(host, scope);
  if (!workflow)
    throw new Error(
      "Enable conversation records before opening this tool presentation",
    );
  const sessionId = input.sessionId as SessionId;
  const conversation = await workflow.getForDisplay(sessionId);
  if (!conversation || conversation.deletedAt)
    throw new Error("Conversation unavailable");
  if (context.projectId && context.projectId !== conversation.projectId)
    throw new Error("Tool presentation scope changed");
  const pending = approvals().pending.find(
    (item) =>
      item.sessionId === conversation.id &&
      (input.phase === "approval"
        ? item.id === input.callId
        : item.call.id === input.callId),
  );
  let call: ToolCall | undefined, result: string | undefined;
  let provider: string | undefined;
  let pendingApproval = false,
    previewOnly = false;
  if (input.phase === "approval") {
    if (!pending) throw toolViewNotFound("Approval no longer pending");
    call = pending.call;
    if (call.approvalPreview !== undefined)
      result = JSON.stringify(call.approvalPreview);
  } else {
    const presentation = live(conversation.projectId);
    const recorded = conversation.messages
      .flatMap((message) => message.toolCalls ?? [])
      .find((item) => item.id === input.callId);
    const checkpoint = conversation.toolExecution;
    const prepared = checkpoint?.assistant.toolCalls?.find(
      (item) => item.id === input.callId,
    );
    const savedResult = (message: (typeof conversation.messages)[number]) =>
      message.role === "tool" && message.toolCallId === input.callId;
    const saved = conversation.messages.find(savedResult);
    const checkpointResult = checkpoint?.results.find(savedResult);
    provider =
      presentation.provider ??
      saved?.toolProvenance?.owner ??
      checkpointResult?.toolProvenance?.owner;
    pendingApproval = !!pending;
    previewOnly =
      !presentation.active &&
      !presentation.completed &&
      !pending &&
      !recorded &&
      (prepared ? !checkpointResult : !!presentation.preview);
    call =
      presentation.active ??
      presentation.completed?.call ??
      pending?.call ??
      recorded ??
      prepared ??
      presentation.preview;
    if (!call) throw toolViewNotFound("Tool call unavailable");
    if (!presentation.active) {
      // Only a tool provider can use the authoritative result in its contributed
      // renderer. Providerless activity uses the conversation's paged output.
      let retained = saved?.content;
      if (saved?.toolOutputLength !== undefined &&
        (provider || await resolveDeclaredProvider(call.name, conversation.projectId))) {
        const current = await workflow.get(sessionId);
        if (!current || current.deletedAt || current.projectId !== conversation.projectId)
          throw toolViewNotFound("Conversation unavailable");
        retained = current.messages.find(savedResult)?.content;
      }
      result = retained ?? checkpointResult?.content ?? presentation.completed?.content;
    }
  }
  const failed = (() => {
    if (!result) return false;
    try {
      const value = JSON.parse(result);
      return !!value && typeof value === "object" && "error" in value;
    } catch {
      return false;
    }
  })();
  context.signal.throwIfAborted();
  return {
    request: {
      id: `yomni.agent-tools.ui.tool.${input.phase}`,
      sessionId: conversation.id,
      locale: input.locale,
      toolCallId: call.id,
      ...(input.phase === "approval" ? { approvalId: input.callId } : {}),
      tool: {
        name: call.name,
        input: call.input,
        ...(result !== undefined ? { result } : {}),
      },
    },
    context: {
      sessionId: conversation.id,
      ...(conversation.projectId ? { projectId: conversation.projectId } : {}),
      ...(conversation.workspaceBinding?.path
        ? { workspacePath: conversation.workspaceBinding.path }
        : {}),
      runId: pending?.runId ?? conversation.run?.runId ?? "",
    },
    readOnly: input.phase === "approval" || pendingApproval || previewOnly,
    ...(provider ? { provider } : {}),
    ...(previewOnly
      ? { invokeError: "Tool preview is read only" }
      : input.phase === "result" && failed
        ? { invokeError: "Tool action unavailable after failure" }
        : {}),
  };
}
