import { workspaceServices } from "@anypal/plugin-sdk/workspace-services";
import { agentSupportContributions } from "@anypal/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@anypal/plugin-sdk/tool-provider";
import { definePlugin, type PluginModule } from "@anypal/plugin-sdk";
import { declaredTools } from "@anypal/plugin-sdk/agent";
import manifest from "../pal-manifest.json";
import { searchProject, type SearchInput } from "./ripgrep";
import { researchProject, type ResearchInput } from "./research";
const activateContributions: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  await import("@vscode/ripgrep");
  const plugin = definePlugin((pal) => {
    for (const definition of manifest.declarations.provides.commands)
      pal.command.register({
        ...definition,
        visibility: "public",
        run: (raw, execution) =>
          definition.id === "pal.search.research"
            ? researchProject(
                raw as ResearchInput,
                execution.context,
                execution.command,
              )
            : searchProject(
                raw as SearchInput,
                execution.context,
                definition.id === "pal.search.files",
                execution.command,
              ),
      });
  });
  const commandIds = [
    "pal.search.content",
    "pal.search.files",
    "pal.search.research",
  ];
  return {
    ...(await plugin.activate(host)),
    tools: declaredTools(manifest).map((definition, index) => ({
      definition,
      isAvailable: (context) => !!context.workspacePath,
      execute: (raw, context) => {
        if (!host.command)
          throw new Error("Host command dispatcher unavailable");
        return host.command(context).execute(commandIds[index]!, raw);
      },
    })),
  };
};

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
