import type {
  ToolContext,
  PluginContext,
  ProcessSnapshot,
} from "@anypal/contracts";
import type { PluginRuntime } from "@anypal/plugin-host";

/** Binds backend calls to host-supplied identity, registration generation and policy. */
export function backendCommandClient(options: {
  owner: string;
  activation: AbortSignal;
  registry: PluginRuntime["commands"];
  current(): ToolContext | undefined;
  scope(projectId?: string): AbortSignal;
  account(): AbortSignal;
  bindOperation(processId: string, signal: AbortSignal): void;
}): NonNullable<PluginContext["command"]> {
  return (context) => {
    options.activation.throwIfAborted();
    const invoked = options.registry.currentContext();
    const tool = options.current();
    const current = !context
      ? (invoked ?? tool)
      : invoked &&
          invoked.projectId === context.projectId &&
          invoked.sessionId === context.sessionId &&
          invoked.workspacePath === context.workspacePath &&
          invoked.runId === context.runId &&
          invoked.toolCallId === context.toolCallId
        ? invoked
        : tool;
    context ??= current;
    if (
      !current ||
      !context ||
      current.projectId !== context.projectId ||
      current.sessionId !== context.sessionId ||
      current.workspacePath !== context.workspacePath ||
      current.runId !== context.runId
    )
      throw new Error("Commands require an invoking tool or UI context");
    const authority = options.registry.authority(current);
    const signal = AbortSignal.any([
      context.signal,
      current.signal,
      options.activation,
      options.scope(current.projectId),
      options.account(),
    ]);
    const bound = Object.freeze({ ...current, signal });
    const request = authority?.request ?? {
      id: options.owner,
      sessionId: bound.sessionId,
      locale: "zh-CN",
      ...(bound.projectId ? { projectId: bound.projectId } : {}),
      ...(bound.toolCallId ? { toolCallId: bound.toolCallId } : {}),
    };
    return {
      execute: async (id, input) => {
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
        // A backend tool's pipe belongs to its real operation. PTY/session starts
        // deliberately outlive short UI requests and use the resource lifetime.
        if (
          id === "pal.process.start" &&
          bound.toolCallId &&
          (input as { mode?: string })?.mode === "pipe"
        ) {
          const resource = result as ProcessSnapshot;
          options.bindOperation(resource.processId, signal);
        }
        signal.throwIfAborted();
        return result;
      },
    };
  };
}
