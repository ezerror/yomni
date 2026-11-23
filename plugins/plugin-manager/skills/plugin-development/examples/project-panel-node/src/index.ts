import type { PluginModule, ProjectCatalogEvent } from "@yomni/contracts";
import { declaredTool } from "@yomni/plugin-sdk/agent";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import manifest from "../yomni-manifest.json";

export const activate: PluginModule["activate"] = async (host) =>
  toolProviderContributions(host, {
    tools: [
      {
        definition: declaredTool(manifest, "project_lens_summary"),
        async execute(_input, context) {
          const catalog = host.services?.projects;
          if (!catalog)
            throw new Error(
              "Enable the project provider before reading projects",
            );
          const event = (await catalog.call(
            "snapshot",
            {},
            context,
          )) as ProjectCatalogEvent;
          context.signal.throwIfAborted();
          return {
            revision: event.revision,
            projects: event.snapshot.items.map(({ id, name }) => ({
              id,
              name,
            })),
          };
        },
      },
    ],
    ui: [
      {
        id: manifest.declarations.provides.ui[0]!.id,
        slot: "yomni.ui.panel",
        scope: "project",
        frontend: "main",
        launcher: { title: manifest.title, icon: "folder" },
        requiredPermissions: manifest.permissions,
        commands: manifest.declarations.consumes.commands.map(
          (command) => command.id,
        ),
        render: async () => ({ title: manifest.title, children: [] }),
      },
    ],
  });
