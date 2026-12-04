import {
  AGENT_RUNTIME_CONTRACT,
  AGENT_HARNESS_CONTRACT,
  MANAGED_TERMINAL_PROVIDER_CONTRACT,
  type AgentRunInvocation,
  type PluginModule,
} from "@yomni/contracts";
import { PiOwner } from "./owner";
import { preparePiTerminal } from "./terminal-launch";
import manifest from "../yomni-manifest.json";

export const activate: PluginModule["activate"] = async (host) => {
  const owner = new PiOwner(host);
  await owner.packages.initialize();
  return {
    commands: manifest.declarations.provides.commands.map((declaration) => ({
      ...declaration,
      visibility: "private" as const,
      run: (
        input: unknown,
        execution: import("@yomni/contracts").PluginCommandExecution,
      ) => owner.settings(input, execution),
    })),
    settings: {
      commands: manifest.declarations.provides.commands.map(
        (command) => command.id,
      ),
      timeoutMs: 0,
    },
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
              const bound = { ...request, signal };
              yield* owner.runtime(dependencies, context, bound).run(bound);
            },
          },
        },
      },
      "yomni.pi-agent.terminal-launch": {
        ...MANAGED_TERMINAL_PROVIDER_CONTRACT,
        methods: {
          prepare: {
            requiredPermissions: [
              "yomni.models.use",
              "yomni.models.generate",
              "yomni.process.spawn",
            ],
            call: (input, context) =>
              preparePiTerminal(host, owner.assets, input, context, owner.packages),
          },
        },
      },
    },
  };
};
