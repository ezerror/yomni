import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import { definePlugin, type PluginModule } from "@yomni/plugin-sdk";
import { declaredTools } from "@yomni/plugin-sdk/agent";
import manifest from "../yomni-manifest.json";
import { searchProject, type SearchInput } from "./ripgrep";
import { researchProject, type ResearchInput } from "./research";
const activateContributions: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  await import("@vscode/ripgrep");
  const plugin = definePlugin((yomni) => {
    for (const definition of manifest.declarations.provides.commands)
      yomni.command.register({
        ...definition,
        visibility: "public",
        run: (raw, execution) =>
          definition.id === "yomni.search.research"
            ? researchProject(
                raw as ResearchInput,
                execution.context,
                execution.command,
              )
            : searchProject(
                raw as SearchInput,
                execution.context,
                definition.id === "yomni.search.files",
                execution.command,
              ),
      });
  });
  const commandIds = [
    "yomni.search.content",
    "yomni.search.files",
    "yomni.search.research",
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
