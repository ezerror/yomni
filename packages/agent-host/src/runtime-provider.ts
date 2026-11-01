import {
  AGENT_RUNTIME_CONTRACT,
  type AgentEvent,
  type AgentRuntimeFactory,
  type ServiceBinding,
} from "@anypal/contracts";
import type { ServiceRegistry } from "@anypal/plugin-host";

/** Host capabilities are injected for each run; no default implementation is linked into the host. */
export function serviceAgentFactory(
  services: ServiceRegistry,
  binding: (projectId?: string) => ServiceBinding | undefined,
  demand?: (owner: string) => Promise<void>,
): AgentRuntimeFactory {
  return (dependencies) => ({
    async *run(request) {
      const selected = binding(request.projectId);
      if (!selected)
        throw new Error(
          "AGENT_UNAVAILABLE: configure host.agent service binding",
        );
      request.signal.throwIfAborted();
      await demand?.(selected.provider);
      request.signal.throwIfAborted();
      const handle = services.hostHandle(
        selected,
        AGENT_RUNTIME_CONTRACT,
        request.projectId,
      );
      const stream = handle.stream(
        "run",
        { dependencies, request },
        {
          ...(request.projectId ? { projectId: request.projectId } : {}),
          sessionId: request.sessionId,
          signal: request.signal,
        },
      );
      // No prefetch: caller persists each checkpoint before advancing the plugin iterator.
      for await (const event of stream) yield event as AgentEvent;
    },
  });
}
