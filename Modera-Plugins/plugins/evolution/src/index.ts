import manifest from "../plugin.json";
import {
  declaredTool,
  type PluginModule,
  type RevisionCommand,
} from "@modera/plugin-sdk";

export const activate: PluginModule["activate"] = async (host) => ({
  tools: [
    {
      definition: declaredTool(manifest, "plugin_revision"),
      isAvailable: () => !!host.revisions,
      execute: async (input, context) => {
        if (!host.revisions)
          throw new Error("Plugin revision host unavailable");
        return host.revisions.execute(input as RevisionCommand, context);
      },
    },
  ],
});
