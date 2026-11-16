import type { PluginModule } from "@yomni/plugin-sdk";
import { declaredTool } from "@yomni/plugin-sdk/agent";
import manifest from "../yomni-manifest.json";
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
      id: pkg.yomni.id + ".panel",
      slot: "yomni.ui.panel",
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
