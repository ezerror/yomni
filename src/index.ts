import {
  definePlugin,
  declaredTools,
  type PluginModule,
} from "@pal/plugin-sdk";
import manifest from "../plugin.json";
import { searchProject, type SearchInput } from "./ripgrep";
import { researchProject, type ResearchInput } from "./research";
export const activate: PluginModule["activate"] = async (host) => {
  await import("@vscode/ripgrep");
  const plugin = definePlugin((pal) => {
    for (const definition of manifest.declarations.provides.commands)
      pal.commands.register({
        ...definition,
        visibility: "public",
        run: (raw, execution) =>
          definition.id === "pal.search.research"
            ? researchProject(
                raw as ResearchInput,
                execution.context,
                execution.commands,
              )
            : searchProject(
                raw as SearchInput,
                execution.context,
                definition.id === "pal.search.files",
                execution.commands,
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
        if (!host.commands)
          throw new Error("Host command dispatcher unavailable");
        return host.commands(context).execute(commandIds[index]!, raw);
      },
    })),
  };
};
