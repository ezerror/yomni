import type { PluginModule, PluginManifest } from "@modera/plugin-sdk";
import { declaredTool } from "@modera/plugin-sdk";
import rawManifest from "../plugin.json";
const manifest = rawManifest as PluginManifest;
export const activate: PluginModule["activate"] = async () => ({
  tools: [
    {
      definition: declaredTool(manifest, manifest.tools![0]!.id),
      async execute(input, context) {
        context.signal.throwIfAborted();
        if (
          !input ||
          typeof input !== "object" ||
          !("message" in input) ||
          typeof input.message !== "string"
        )
          throw new Error("message must be a string");
        return { message: input.message };
      },
    },
  ],
  ui: [
    {
      id: manifest.id + ".panel",
      slot: "pal.ui.panel",
      frontend: "main",
      launcher: { title: manifest.name, icon: "box" },
      requiredPermissions: [],
      async render() {
        return {
          title: manifest.name,
          data: { message: "Make it your own." },
          children: [],
        };
      },
    },
  ],
});
