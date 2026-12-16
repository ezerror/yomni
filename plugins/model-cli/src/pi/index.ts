import {
  AGENT_RUNTIME_CONTRACT,
  AGENT_HARNESS_CONTRACT,
  MANAGED_TERMINAL_PROVIDER_CONTRACT,
  type AgentRunInvocation,
  type PluginContext,
  type PluginContributions,
} from "@yomni/contracts";
import { DiagnosticsClient } from "@yomni/plugin-sdk";
import { cliRunFailure } from "../cli-run-failure";
import { PiOwner } from "./owner";
import { preparePiTerminal } from "./terminal-launch";
import { piHarnessId, piHarnessService, piRuntimeService, piTerminalService } from "./identity";

export function piContributions(host: PluginContext, owner: PiOwner) {
  return {
    services: {
      [piHarnessService]: {
        ...AGENT_HARNESS_CONTRACT,
        methods: {
          describe: {
            call: async (_input, { signal }) => ({
              id: piHarnessId,
              runtimeId: piRuntimeService,
              name: "Pi",
              available: await owner.packages.available(signal),
            }),
          },
        },
      },
      [piRuntimeService]: {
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
              try {
                yield* owner.runtime(dependencies, context, bound).run(bound);
              } catch (error) {
                if (signal.aborted) throw error;
                const failure = cliRunFailure(error, "pi");
                if (host.services?.diagnostics)
                  void new DiagnosticsClient(host.services.diagnostics).record(failure.event, bound.sessionId);
                throw failure.error;
              }
            },
          },
        },
      },
      [piTerminalService]: {
        ...MANAGED_TERMINAL_PROVIDER_CONTRACT,
        methods: {
          prepare: {
            requiredPermissions: [
              "yomni.models.use",
              "yomni.models.generate",
              "yomni.process.spawn",
            ],
            call: (input, context) =>
              preparePiTerminal(host, owner.assets, input, context, owner.packages, owner.storage),
          },
        },
      },
    },
  } satisfies PluginContributions;
}
