import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import { definePlugin, type PluginModule } from "@yomni/plugin-sdk";
import manifest from "../yomni-manifest.json";
import { withCommands } from "./adapters/host";
import { ReviewCommands, type ReviewInput } from "./commands/review";
import { WorkspaceChangeReview } from "./run-changes";
import { registerReviewPanel } from "./ui";
import { withCommands as executeWithCommands } from "./adapters/host";
import { repository } from "./git-backend";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { ReviewAnnotations } from "./review-annotations";

type DomainPluginContext = PluginContext & DesktopPluginCapabilities;
const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    workspaceServices(host);
    const changes = new WorkspaceChangeReview(host.storagePath);
    const commands = new ReviewCommands(changes);
    const annotations = new ReviewAnnotations(host, changes);
    const plugin = definePlugin<DomainPluginContext>((yomni) => {
      for (const definition of manifest.declarations.provides.commands) {
        yomni.command.register({
          ...definition,
          visibility: definition.visibility as "public" | "private",
          run: async (input, execution) => {
            if (definition.id === "yomni.git.project.load")
              return executeWithCommands(execution.command, async () => {
                const root = await repository(execution.context).catch(
                  (error) => {
                    if (/not a git repository/i.test(String(error)))
                      return undefined;
                    throw error;
                  },
                );
                if (!root)
                  return { repository: false, added: 0, removed: 0, files: 0 };
                const current = await changes.current(
                  execution.context,
                  { kind: "uncommitted" },
                  root,
                );
                return {
                  repository: true,
                  added: current.added,
                  removed: current.removed,
                  files: current.files.length,
                };
              });
            if (definition.id === "yomni.git.project.open") {
              if (!host.panels)
                throw new Error("Review navigation unavailable");
              await host.panels.open(
                "yomni.git.panel",
                undefined,
                execution.context,
              );
              return { opened: true };
            }
            if (definition.id === "yomni.git.review.preview")
              return commands.preview(input as ReviewInput, execution);
            if (definition.id === "yomni.git.review.open") {
              const { runId, path, view } = input as ReviewInput;
              if (!runId || !host.panels)
                throw new Error("Review navigation unavailable");
              await host.panels.open(
                "yomni.git.panel",
                JSON.stringify({
                  runId,
                  ...(path ? { path } : {}),
                  ...(view ? { view } : {}),
                }),
                execution.context,
              );
              return { opened: true };
            }
            return definition.id === "yomni.git.review.patch"
              ? commands.patch(input as ReviewInput, execution)
              : commands.load(input as ReviewInput, execution);
          },
        });
      }
      for (const contribution of manifest.declarations.consumes.slots)
        yomni.slots.contribute(contribution);
      registerReviewPanel(yomni, commands, changes);
    });
    return {
      ...(await plugin.activate(host)),
      services: { "yomni.git.review-annotations": annotations.service() },
      async sessionDeleted(event, signal) {
        await changes.deleteSession(event.sessionId, signal);
        host.invalidateUi?.(event.sessionId);
      },
      runChanges: {
        async begin(context) {
          const service = host.services?.fileChanges;
          const snapshot = context.command
            ? await withCommands(context.command, () =>
                changes.captureWorkspace(context),
              )
            : undefined;
          if (!service && !snapshot) return undefined;
          try {
            const capture = changes.beginEvents(
              context,
              service,
              () => host.invalidateUi?.(context.sessionId),
              snapshot,
            );
            return {
              finish: (signal, commands) =>
                withCommands(commands, () => capture.finish(signal)),
              dispose: () => capture.dispose(),
            };
          } catch (error) {
            changes.releaseWorkspace(snapshot);
            throw error;
          }
        },
      },
    };
  };

export const activate: PluginModule<DomainPluginContext>["activate"] = async (
  host,
) => agentSupportContributions(host, (await activateContributions(host)) ?? {});
