import { cancellable } from "@yomni/plugin-host";
import type { ToolSlotReply } from "../../shared/tool-slot-transport";
import { randomUUID } from "node:crypto";
import type { PluginSlotRequest } from "@yomni/contracts";
import type { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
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
  private readonly closedBindings = new Map<string, number>();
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
    for (const [token, owner] of this.closedBindings)
      if (owner === sender) this.closedBindings.delete(token);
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
    if (!entry && this.closedBindings.get(token) === sender)
      throw new ToolSlotCancelledError();
    if (!entry || entry.sender !== sender)
      throw new Error("Tool presentation closed");
    if (input.operation === "close" || input.operation === "dispose") {
      entry.controller.abort(new ToolSlotCancelledError());
      this.bindings.delete(token);
      this.closedBindings.set(token, sender);
      return null;
    }
    let view: Awaited<ReturnType<ToolSlotService["hydrate"]>>;
    try {
      view = await this.hydrate(entry.binding, entry.controller.signal);
    } catch (error) {
      if (entry.controller.signal.aborted) throw entry.controller.signal.reason;
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "NOT_FOUND" &&
        "source" in error &&
        error.source === "tool-presentation"
      ) {
        // This sender previously opened a real record. Its removal revokes
        // only that presentation token; unknown tokens never reach this branch.
        const reason = new ToolSlotCancelledError();
        entry.controller.abort(reason);
        this.bindings.delete(token);
        this.closedBindings.set(token, sender);
        throw reason;
      }
      throw error;
    }
    const { request, context, readOnly, invokeError, provider } = view;
    entry.controller.signal.throwIfAborted();
    if (
      invokeError &&
      (input.operation === "invoke" ||
        (input.operation === "renderView" && input.action))
    )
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
        provider,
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
