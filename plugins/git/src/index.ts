import { definePlugin, type PluginModule } from "@anypal/plugin-sdk";
import manifest from "../pal-manifest.json";
import { withCommands } from "./adapters/host";
import { ReviewCommands, type ReviewInput } from "./commands/review";
import { WorkspaceChangeReview } from "./run-changes";
import { registerReviewPanel } from "./ui";
export const activate: PluginModule["activate"] = async (host) => {
  const changes = new WorkspaceChangeReview(host.storagePath);
  const commands = new ReviewCommands(changes);
  const plugin = definePlugin((pal) => {
    for (const definition of manifest.declarations.provides.commands) {
      pal.command.register({
        ...definition,
        visibility: definition.visibility as "public" | "private",
        run: async (input, execution) => {
          if (definition.id === "pal.git.review.preview")
            return commands.preview(input as ReviewInput, execution);
          if (definition.id === "pal.git.review.open") {
            const { runId } = input as ReviewInput;
            if (!runId || !host.panels)
              throw new Error("Review navigation unavailable");
            await host.panels.open(
              "pal.git.panel",
              undefined,
              execution.context,
            );
            return { opened: true };
          }
          return definition.id === "pal.git.review.patch"
            ? commands.patch(input as ReviewInput, execution)
            : commands.load(input as ReviewInput, execution);
        },
      });
    }
    registerReviewPanel(pal, commands, changes);
  });
  return {
    ...(await plugin.activate(host)),
    runChanges: {
      async begin(context) {
        const service = host.services?.fileChanges;
        if (!service) return undefined;
        const capture = changes.beginEvents(context, service, () =>
          host.invalidateUi?.(context.sessionId),
        );
        if (!capture) return undefined;
        return {
          finish: (signal, commands) =>
            withCommands(commands, () => capture.finish(signal)),
          dispose: () => capture.dispose(),
        };
      },
    },
  };
};
