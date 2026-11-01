import { cancellable } from "@anypal/plugin-host";
import type { ToolSlotReply } from "../../shared/tool-slot-transport";
import { randomUUID } from "node:crypto";
import type {
  PluginSlotRequest,
  PluginUiRequest,
  SessionId,
} from "@anypal/contracts";
import type { ToolExecutor } from "@anypal/agent-host";
import type { PluginService } from "../plugins/plugin-service";
import type { ProjectAccess as ProjectService } from "../projects/project-client";
import type { ConversationService } from "../services/conversation-service";
import { conversationScope, conversationWorkspace } from "../services/conversation-workspace";
import type { ApprovalService } from "../tools/approval-service";
import { toolUiState } from "../ipc/tool-ui-state";

class ToolSlotCancelledError extends Error {
  constructor() {
    super("Tool presentation closed");
    this.name = "AbortError";
  }
}
export interface ToolSlotBinding {
  sessionId: string;
  locale: string;
  phase: "approval" | "result";
  callId: string;
}
/** Authoritative tool records supply context; consumers cannot submit preview/result data. */
export class ToolSlotService {
  private readonly bindings = new Map<
    string,
    {
      sender: number;
      binding: ToolSlotBinding;
      projectId: string;
      workspacePath: string | undefined;
      controller: AbortController;
    }
  >();
  private readonly epochs = new Map<number, number>();
  constructor(
    private plugins: PluginService,
    private projects: ProjectService,
    private conversations: ConversationService,
    private approvals: ApprovalService,
    private executor: ToolExecutor,
  ) {}
  async open(sender: number, binding: ToolSlotBinding) {
    if (
      [...this.bindings.values()].filter((b) => b.sender === sender).length >=
      512
    )
      throw new Error("Too many tool presentations");
    const epoch = this.epochs.get(sender) ?? 0;
    const controller = new AbortController();
    const { context } = await this.hydrate(binding, controller.signal);
    if ((this.epochs.get(sender) ?? 0) !== epoch)
      throw new Error("Tool presentation owner closed");
    const token = randomUUID();
    this.bindings.set(token, {
      sender,
      binding,
      controller,
      projectId: context.projectId,
      workspacePath: context.workspacePath,
    });
    return { token };
  }
  closeOwner(sender: number) {
    this.epochs.set(sender, (this.epochs.get(sender) ?? 0) + 1);
    for (const [token, entry] of this.bindings)
      if (entry.sender === sender) {
        entry.controller.abort(new ToolSlotCancelledError());
        this.bindings.delete(token);
      }
  }
  async callTransport(
    sender: number,
    token: string,
    input: PluginSlotRequest | { operation: "close" },
  ): Promise<ToolSlotReply> {
    try {
      return { status: "ok", value: await this.call(sender, token, input) };
    } catch (error) {
      if (error instanceof ToolSlotCancelledError)
        return { status: "cancelled" };
      throw error;
    }
  }
  async call(
    sender: number,
    token: string,
    input: PluginSlotRequest | { operation: "close" },
  ) {
    const entry = this.bindings.get(token);
    if (
      !entry &&
      (input.operation === "close" || input.operation === "dispose")
    )
      return null;
    if (!entry || entry.sender !== sender)
      throw new Error("Tool presentation closed");
    if (input.operation === "close" || input.operation === "dispose") {
      entry.controller.abort(new ToolSlotCancelledError());
      this.bindings.delete(token);
      return null;
    }
    const { request, context, pendingApproval, previewOnly } = await this.hydrate(
      entry.binding,
      entry.controller.signal,
    );
    entry.controller.signal.throwIfAborted();
    if (previewOnly && input.operation === "invoke")
      throw new Error("Tool preview is read only");
    if (
      context.projectId !== entry.projectId ||
      context.workspacePath !== entry.workspacePath
    ) {
      entry.controller.abort();
      this.bindings.delete(token);
      throw new Error("Tool presentation scope changed");
    }
    const slot = `pal.app-tools.ui.tool.${entry.binding.phase}`;
    const slotContext = {
      tool: {
        name: request.tool!.name,
        input: request.tool!.input,
        ...(entry.binding.phase === "result" &&
        request.tool!.result !== undefined
          ? { result: request.tool!.result }
          : {}),
        callId: request.toolCallId,
        phase: entry.binding.phase,
      },
      locale: entry.binding.locale,
    };
    if (input.operation === "mount") {
      if (input.slot !== slot)
        throw new Error("Tool presentation slot mismatch");
      input = { ...input, context: slotContext };
    } else if (input.operation === "update") {
      input = { ...input, context: slotContext };
    }
    if (
      input.operation === "invoke" &&
      entry.binding.phase === "result" &&
      request.tool?.result &&
      toolUiState(request.tool.result, request.locale)
    )
      throw new Error("Tool action unavailable after failure");
    const result = await cancellable(
      this.plugins.toolSlotCall(
        `tool:${token}`,
        input,
        context,
        request,
        entry.binding.phase === "approval" || pendingApproval || previewOnly,
      ),
      entry.controller.signal,
    );
    entry.controller.signal.throwIfAborted();
    return result;
  }
  private async hydrate(binding: ToolSlotBinding, signal: AbortSignal) {
    signal.throwIfAborted();
    const conversation = await this.conversations.get(
      binding.sessionId as SessionId,
    );
    if (!conversation || conversation.deletedAt)
      throw new Error("Conversation unavailable");
    const scopeId = conversationScope(this.projects, conversation.projectId);
    if (scopeId !== conversation.projectId)
      throw new Error("Tool presentation scope changed");
    let call, result: string | undefined;
    let pendingApproval = false;
    let previewOnly = false;
    if (binding.phase === "approval") {
      const pending = this.approvals
        .list()
        .find(
          (item) =>
            item.id === binding.callId && item.sessionId === conversation.id,
        );
      if (!pending) throw new Error("Approval no longer pending");
      call = pending.call;
      if (call.approvalPreview !== undefined)
        result = JSON.stringify(call.approvalPreview);
    } else {
      const active = this.executor.activeCall(conversation.id, binding.callId);
      const completed = this.executor.completedCall(
        conversation.id,
        binding.callId,
      );
      const pending = this.approvals
        .list()
        .find(
          (item) =>
            item.sessionId === conversation.id &&
            item.call.id === binding.callId,
        );
      pendingApproval = !!pending;
      const recorded = conversation.messages
        .flatMap((message) => message.toolCalls ?? [])
        .find((item) => item.id === binding.callId);
      const preview = this.executor.previewCall(conversation.id, binding.callId);
      previewOnly = !active && !completed && !pending && !recorded && !!preview;
      call =
        active ??
        completed?.call ??
        pending?.call ??
        recorded ??
        preview;
      if (!call) throw new Error("Tool call unavailable");
      if (!active)
        result =
          conversation.messages.find(
            (message) =>
              message.role === "tool" && message.toolCallId === binding.callId,
          )?.content ?? completed?.content;
    }
    const workspacePath = (await conversationWorkspace(
      this.projects, this.conversations, scopeId, conversation.id,
    )).path;
    signal.throwIfAborted();
    const request: PluginUiRequest = {
      id: `pal.app-tools.ui.tool.${binding.phase}`,
      sessionId: conversation.id,
      locale: binding.locale,
      toolCallId: call.id,
      ...(binding.phase === "approval" ? { approvalId: binding.callId } : {}),
      tool: {
        name: call.name,
        input: call.input,
        ...(result !== undefined ? { result } : {}),
      },
    };
    return {
      request,
      pendingApproval,
      previewOnly,
      context: {
        sessionId: conversation.id,
        projectId: scopeId,
        ...(workspacePath ? { workspacePath } : {}),
        runId: "tool-presentation",
        signal,
      },
    };
  }
}
