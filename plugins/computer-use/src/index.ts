import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import { definePlugin, type PluginModule } from "@yomni/plugin-sdk";
import { declaredTools } from "@yomni/plugin-sdk/agent";
import manifest from "../yomni-manifest.json";
import { ComputerService } from "./service";

let service: ComputerService | undefined;
const activateContributions: PluginModule["activate"] = async (host) => {
  const runtime = new ComputerService(host);
  service = runtime;
  const registered = await definePlugin((yomni) => {
    for (const declaration of manifest.declarations.provides.commands)
      yomni.command.register({
        ...declaration,
        visibility: declaration.visibility as "public" | "private",
        async run(input, execution) {
          const context = execution.context;
          context.signal.throwIfAborted();
          const operation = declaration.id.slice("yomni.computer-use.".length);
          if (operation === "status") return runtime.status(context);
          if (operation === "install") return runtime.install(context);
          if (operation === "stop") return runtime.stop();
          if (operation === "resume") return runtime.resume();
          return runtime.execute(
            operation as "tools" | "observe" | "action" | "release",
            input,
            context,
          );
        },
      });
  }).activate(host);
  return {
    ...registered,
    sessionDeleted: (event) => runtime.forget(event.projectId, event.sessionId),
    settings: {
      timeoutMs: 120000,
      commands: [
        "yomni.computer-use.status",
        "yomni.computer-use.install",
        "yomni.computer-use.stop",
        "yomni.computer-use.resume",
      ],
    },
    tools: declaredTools(manifest).map((definition) => ({
      definition,
      async prepare(input) {
        return { input, preview: input, executionTimeoutMs: 180000 };
      },
      async execute(input, context) {
        if (!host.command)
          throw new Error("Host command dispatcher unavailable");
        return host
          .command(context)
          .execute(
            "yomni.computer-use." + definition.id.slice("computer_".length),
            input,
          );
      },
    })),
  };
};
export const deactivate: PluginModule["deactivate"] = async () => {
  const current = service;
  service = undefined;
  await current?.dispose();
};

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
