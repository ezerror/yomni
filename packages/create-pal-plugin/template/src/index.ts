import type { PluginModule } from "@anypal/plugin-sdk";
import { declaredTool } from "@anypal/plugin-sdk/agent";
import manifest from "../pal-manifest.json";
import pkg from "../package.json";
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
      id: pkg.pal.id + ".panel",
      slot: "pal.ui.panel",
      frontend: "main",
      launcher: { title: manifest.title, icon: "box" },
      requiredPermissions: [],
      async render() {
        return {
          title: manifest.title,
          data: { message: "Make it your own." },
          children: [],
        };
      },
    },
  ],
});
