import {
  AGENT_RUNTIME_CONTRACT,
  AGENT_HARNESS_CONTRACT,
  type AgentRunInvocation,
  type PluginModule,
} from "@yomni/contracts";
import { PiRuntime } from "./pi-runtime";

export const activate: PluginModule["activate"] = async (host) => ({
  services: {
    "yomni.pi-agent.harness": {
      ...AGENT_HARNESS_CONTRACT,
      methods: {
        describe: {
          call: async () => ({ id: "yomni.pi-agent.runtime", name: "Pi" }),
        },
      },
    },
    "yomni.pi-agent.runtime": {
      ...AGENT_RUNTIME_CONTRACT,
      methods: {
        run: {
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
            yield* new PiRuntime(dependencies).run({ ...request, signal });
          },
        },
      },
    },
  },
});
