import { cancellable } from "@anypal/plugin-host";
import type { ToolSlotReply } from "../../shared/tool-slot-transport";
import { randomUUID } from "node:crypto";
import type { PluginSlotRequest } from "@anypal/contracts";
import type { AgentToolsClient } from "@anypal/plugin-sdk/agent-tools";
import type { PluginService } from "../plugins/plugin-service";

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
/** Window tokens and transport retain only the view supplied by the ordinary owner. */
export class ToolSlotService {
  private readonly bindings = new Map<
    string,
    {
      sender: number;
      binding: ToolSlotBinding;
      projectId: string | undefined;
      workspacePath: string | undefined;
      controller: AbortController;
    }
  >();
  private readonly epochs = new Map<number, number>();
  constructor(
    private plugins: PluginService,
    private executor: Pick<AgentToolsClient, "view">,
  ) {}
  async open(sender: number, binding: ToolSlotBinding) {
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
    const { request, context, readOnly, invokeError } = await this.hydrate(
      entry.binding,
      entry.controller.signal,
    );
    entry.controller.signal.throwIfAborted();
    if (invokeError && input.operation === "invoke")
      throw new Error(invokeError);
    if (
      context.projectId !== entry.projectId ||
      context.workspacePath !== entry.workspacePath
    ) {
      entry.controller.abort();
      this.bindings.delete(token);
      throw new Error("Tool presentation scope changed");
    }
    const slot = request.id;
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
    const result = await cancellable(
      this.plugins.toolSlotCall(
        `tool:${token}`,
        input,
        context,
        request,
        readOnly,
      ),
      entry.controller.signal,
    );
    entry.controller.signal.throwIfAborted();
    return result;
  }
  private async hydrate(binding: ToolSlotBinding, signal: AbortSignal) {
    signal.throwIfAborted();
    const view = await this.executor.view(binding, {
      sessionId: binding.sessionId,
      signal,
    });
    signal.throwIfAborted();
    return { ...view, context: { ...view.context, signal } };
  }
}
