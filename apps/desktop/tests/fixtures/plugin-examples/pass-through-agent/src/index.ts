import {
  AGENT_RUNTIME_CONTRACT,
  type AgentRunInvocation,
  type PluginModule,
} from "@anypal/contracts";

/** Minimal second implementation: one model call, intentionally no tools or context/retry policies. */
export const activate: PluginModule["activate"] = async () => ({
  services: {
    "example.pass-through-agent.runtime": {
      ...AGENT_RUNTIME_CONTRACT,
      methods: {
        run: {
          timeoutMs: 0,
          call: async () => {
            throw new Error("Use the streaming runtime API");
          },
          async *stream(input, context) {
            const { dependencies, request } = input as AgentRunInvocation;
            const signal = AbortSignal.any([request.signal, context.signal]);
            signal.throwIfAborted();
            await dependencies.waitForResume?.(signal);
            let completed = false;
            for await (const event of dependencies.model.stream({
              ...request,
              tools: [],
              signal,
            })) {
              signal.throwIfAborted();
              if (event.type === "tool-call")
                throw new Error("Pass-through Agent does not execute tools");
              yield event;
              if (event.type === "completed") {
                completed = true;
                break;
              }
            }
            if (!completed) throw new Error("Model stream did not complete");
          },
        },
      },
    },
  },
});
