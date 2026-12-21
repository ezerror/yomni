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
import { git, repository } from "./git-backend";
import { join } from "node:path";
import { networkFetch } from "@yomni/plugin-sdk/network-transport";
import { NotificationPublisherClient } from "@yomni/plugin-sdk/notifications";
import {
  githubRepository,
  pullRequestNumber,
  readPullRequest,
} from "./github-pull-request";
import { PullRequestWatches } from "./pull-request-watches";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { ReviewAnnotations } from "./review-annotations";
import { ProjectRepositories } from "./project-repositories";

type DomainPluginContext = PluginContext & DesktopPluginCapabilities;
const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    workspaceServices(host);
    const changes = new WorkspaceChangeReview(host.storagePath);
    const repositories = new ProjectRepositories(host);
    const commands = new ReviewCommands(changes,repositories);
    host.lifetime.defer(() => commands.dispose());
    const annotations = new ReviewAnnotations(host, changes);
    const watches = new PullRequestWatches(
      join(host.storagePath, "pull-request-watches"),
      async (watch, signal) => {
        const handle = host.services?.network;
        if (!handle) throw new Error("Enable network access to read GitHub");
        const transport = networkFetch(handle, {
          projectId: watch.projectId,
          sessionId: watch.sessionId,
          signal,
        });
        return readPullRequest(
          transport,
          watch.repository,
          watch.number,
          signal,
        );
      },
      async (watch, input) => {
        const handle = host.services?.notificationPublisher;
        if (!handle) throw new Error("Enable Notifications to receive updates");
        await new NotificationPublisherClient(handle, {
          projectId: watch.projectId,
          sessionId: watch.sessionId,
          signal: host.signal,
        }).publish(input);
      },
      host.signal,
    );
    watches.start();
    host.lifetime.defer(() => watches.close());
    const plugin = definePlugin<DomainPluginContext>((yomni) => {
      for (const definition of manifest.declarations.provides.commands) {
        yomni.command.register({
          ...definition,
          visibility: definition.visibility as "public" | "private",
          run: async (input, execution) => {
            if (definition.id.startsWith("yomni.git.pull-request.")) {
              const context = execution.context;
              if (definition.id === "yomni.git.pull-request.stop") {
                await watches.remove(context.sessionId);
                return null;
              }
              const remote = context.workspacePath
                ? await executeWithCommands(execution.command, () =>
                    git(
                      context.workspacePath!,
                      ["remote", "get-url", "origin"],
                      context.signal,
                    ),
                  ).catch(() => "")
                : "";
              const repo = githubRepository(remote);
              if (definition.id === "yomni.git.pull-request.status")
                return {
                  repository: repo,
                  watch: await watches.get(context.sessionId),
                };
              const value = input as { value: string; locale: string };
              if (!repo || !host.services?.notificationPublisher)
                throw new Error("GitHub or Notifications unavailable");
              const number = pullRequestNumber(value.value, repo);
              return watches.follow(
                {
                  repository: repo,
                  number,
                  locale: value.locale,
                  projectId: context.projectId,
                  sessionId: context.sessionId,
                },
                context.signal,
              );
            }
            if (definition.id === "yomni.git.project.repositories")
              return executeWithCommands(execution.command,async()=>{
                const {repositoryId} = input as {repositoryId?:string};
                return repositoryId ? {path:await repositories.resolve(repositoryId,execution.context)} : {items:await repositories.list(execution.context)};
              });
            if (definition.id === "yomni.git.project.load")
              return executeWithCommands(execution.command, async () => {
                const {repositoryId}=input as {repositoryId?:string};
                const root = repositoryId ? await repositories.resolve(repositoryId,execution.context) : await repository(execution.context).catch(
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
              const {repositoryId} = input as {repositoryId?:string};
              if (!host.panels)
                throw new Error("Review navigation unavailable");
              await host.panels.open(
                "yomni.git.panel",
                repositoryId ? JSON.stringify({repositoryId}) : undefined,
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
      services: {
        "yomni.git.review-annotations": annotations.service(),
        "yomni.git.task-review": {
          contract: "yomni.git.task-review", apiVersion: 1,
          methods: {
            open: {
              requiredPermissions: ["yomni.fs.read"],
              async call(raw, context) {
                const { runId, view, taskId, workbenchId } = (raw ?? {}) as Record<string, unknown>;
                if (!context.sessionId || typeof runId !== "string" || !runId || runId.length > 200 ||
                  typeof taskId !== "string" || typeof workbenchId !== "string" ||
                  (view !== "diff" && view !== "preview") || !host.panels?.revealTask)
                  throw new Error("Open a result from its task conversation.");
                await host.panels.revealTask("yomni.git.panel", JSON.stringify({ runId, ...(view === "preview" ? { view } : {}) }), { taskId, workbenchId });
                return { opened: true };
              },
            },
          },
        },
      },
      async sessionDeleted(event, signal) {
        await watches.remove(event.sessionId);
        await changes.deleteSession(event.sessionId, signal);
        host.invalidateUi?.(event.sessionId);
      },
      runChanges: {
        async begin(context) {
          const service = host.services?.fileChanges;
          const snapshots = context.command
            ? await withCommands(context.command, async () => {
                const catalog = await repositories.list(context).catch(()=>[]);
                const roots = catalog.flatMap(item=>item.kind==="git" && item.path ? [{id:item.id,path:item.path}] : []);
                const captures = roots.length ? await Promise.all(roots.map(item=>changes.captureWorkspace(context,item))) : [await changes.captureWorkspace(context)];
                return captures.filter(item=>item!==undefined);
              }) : [];
          if (!service && !snapshots.length) return undefined;
          try {
            const capture = changes.beginEvents(
              context,
              service,
              () => host.invalidateUi?.(context.sessionId),
              snapshots,
            );
            return {
              finish: (signal, commands) =>
                withCommands(commands, () => capture.finish(signal)),
              dispose: () => capture.dispose(),
            };
          } catch (error) {
            for (const snapshot of snapshots) changes.releaseWorkspace(snapshot);
            throw error;
          }
        },
      },
    };
  };

export const activate: PluginModule<DomainPluginContext>["activate"] = async (
  host,
) => agentSupportContributions(host, (await activateContributions(host)) ?? {});
