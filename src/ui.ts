import type { PluginRegistration } from "@pal/plugin-sdk";
import type { ReviewCommands } from "./commands/review";
import manifest from "../plugin.json";
export function registerReviewPanel(
  pal: PluginRegistration,
  commands: ReviewCommands,
) {
  pal.ui.register({
    id: "pal.git.panel",
    slot: "ui.panel",
    scope: "conversation",
    hostRenderer: "review",
    commands: [
      ...manifest.declarations.provides.commands.map((command) => command.id),
      "clipboard.write",
      "files.open",
    ],
    actionLimits: { maxValueChars: 8000, timeoutMs: 30000 },
    viewLimits: { maxChars: 10000000, maxValues: 120000 },
    launcher: {
      title: "Change Review",
      icon: "file",
      locales: { "zh-CN": { title: "变更审查" } },
    },
    requiredPermissions: ["fs.read", "process.spawn", "clipboard.write"],
    async render(request, context, execution) {
      if (!execution) throw new Error("Host command execution unavailable");
      return {
        title: request.locale.startsWith("zh") ? "变更审查" : "Change Review",
        children: [],
        data: await commands.load({}, execution),
      };
    },
  });
}
