import type {
  PluginContext,
  ServiceCallContext,
  ToolContext,
} from "@anypal/contracts";
import type { CommandRegistry } from "./command-registry";
import type { CommandAuthority } from "./command-dispatcher";

/** A backend command client derives identity and restrictions from live runtime scopes. */
export function backendCommandClient(options: {
  owner: string;
  activation: AbortSignal;
  registry: CommandRegistry;
  current?(): ToolContext | undefined;
  serviceContext?(): ServiceCallContext | undefined;
  callPolicy?(): CommandAuthority | undefined;
  resourceSignal?(context: ToolContext): AbortSignal;
  onResult?(
    id: string,
    input: unknown,
    result: unknown,
    context: ToolContext,
    signal: AbortSignal,
  ): void;
}): NonNullable<PluginContext["command"]> {
  return (context) => {
    options.activation.throwIfAborted();
    const invoked = options.registry.currentContext();
    const operation = options.current?.();
    const service = options.serviceContext?.();
    const matches = (
      candidate: ToolContext | undefined,
      selected: ToolContext,
    ) =>
      !!candidate &&
      candidate.projectId === selected.projectId &&
      candidate.sessionId === selected.sessionId &&
      candidate.workspacePath === selected.workspacePath &&
      candidate.runId === selected.runId &&
      candidate.toolCallId === selected.toolCallId;
    let current = !context
      ? (invoked ?? operation)
      : matches(invoked, context)
        ? invoked
        : operation;
    if (!context && !current && service) {
      service.signal.throwIfAborted();
      current = {
        ...(service.projectId ? { projectId: service.projectId } : {}),
        sessionId: service.sessionId ?? "",
        runId: "",
        signal: service.signal,
      };
    }
    if (context && !matches(current, context) && service) {
      service.signal.throwIfAborted();
      if (
        service.projectId !== context.projectId ||
        (service.sessionId ?? "") !== context.sessionId
      )
        throw new Error("Command scope does not match its invoking service");
      current = { ...context, signal: service.signal };
    }
    context ??= current;
    if (!context || !matches(current, context))
      throw new Error(
        "Commands require an invoking operation or service scope",
      );
    const authority =
      options.callPolicy?.() ?? options.registry.authority(current!);
    const signal = AbortSignal.any([
      context.signal,
      current!.signal,
      options.activation,
      ...(options.resourceSignal ? [options.resourceSignal(current!)] : []),
    ]);
    const bound = Object.freeze({ ...current!, signal });
    const request = authority?.request ?? {
      id: options.owner,
      sessionId: bound.sessionId,
      locale: "en",
      ...(bound.projectId ? { projectId: bound.projectId } : {}),
      ...(bound.toolCallId ? { toolCallId: bound.toolCallId } : {}),
    };
    return {
      execute: async (id, input) => {
        signal.throwIfAborted();
        const result = await options.registry.executeBound(
          options.owner,
          id,
          input,
          bound,
          request,
          [id],
          0,
          authority?.permissionBudget,
          authority,
        );
        options.onResult?.(id, input, result, bound, signal);
        signal.throwIfAborted();
        return result;
      },
    };
  };
}
