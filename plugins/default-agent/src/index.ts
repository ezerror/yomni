import {
  AGENT_RUNTIME_CONTRACT,
  type AgentRunInvocation,
  type PluginModule,
} from "@anypal/contracts";
import { AgentLoop } from "./agent-loop";
import { BASE_SYSTEM_POLICY } from "./system-prompt";
import { agentSupportContributions } from "@anypal/plugin-sdk/agent-support-provider";
import { createExecutorSource } from "@anypal/plugin-sdk/executors";

const activateContributions: PluginModule["activate"] = async (host) => ({
  promptPolicy: {
    id: "pal.default-agent.system-policy",
    text: BASE_SYSTEM_POLICY,
  },
  services: {
    "pal.default-agent.executors": createExecutorSource(host, {
      list: async () => ({
        title: "PAL",
        items: [
          {
            id: "default",
            name: "PAL",
            description: "Start a conversation with the selected model",
            kind: "default",
          },
        ],
      }),
      resolve: async (id) => {
        if (id !== "default")
          throw new Error(
            "Choose the default PAL agent from the current catalog",
          );
        return {
          id,
          name: "PAL",
          description: "Start a conversation with the selected model",
          kind: "default",
          revision: "1",
        };
      },
    }),
    "pal.default-agent.runtime": {
      ...AGENT_RUNTIME_CONTRACT,
      methods: {
        run: {
          // The Agent enforces active-time budgets; pausing must not consume a channel deadline.
          timeoutMs: 0,
          call: async () => {
            throw new Error("Agent runtime requires streaming");
          },
          async *stream(input, context) {
            const { dependencies, request } = input as AgentRunInvocation;
            const signal = AbortSignal.any([
              host.signal,
              request.signal,
              context.signal,
            ]);
            yield* new AgentLoop(dependencies).run({ ...request, signal });
          },
        },
      },
    },
  },
});

export const activate: PluginModule["activate"] = async (host) =>
  agentSupportContributions(host, (await activateContributions(host)) ?? {});
