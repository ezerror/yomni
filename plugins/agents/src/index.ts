import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import type { PluginContext } from "@yomni/contracts/plugin";

import type {
  PluginModule,
  ToolContribution,
  PluginCommandContribution,
} from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
import { AgentStore } from "./store.ts";
import { settingsCommands } from "./ui.ts";
import { describeRoles } from "./role-catalog.ts";
import { delegation, executionContext } from "./delegation.ts";
import { createExecutorSource } from "@yomni/plugin-sdk/executors";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";
import { OrchestrationExecution } from "./orchestration-execution.ts";
import { OrchestrationService } from "./orchestration-service.ts";
import {
  orchestrationRenderers,
  orchestrationSlotContributions,
} from "./orchestration-ui.ts";
import type { ToolContext } from "@yomni/contracts";
import type { PairAction } from "./orchestration-peers.ts";

type DomainPluginContext = PluginContext &
  Pick<DesktopPluginCapabilities, "panels">;
const orchestrationPrefix = "yomni.agents.orchestration.";
function teamScope(context: ToolContext) {
  if (!context.projectId || !context.sessionId)
    throw new Error("Open a project team conversation.");
  return { projectId: context.projectId, sessionId: context.sessionId };
}

const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    const store = new AgentStore(host.storagePath);
    await store.load();
    const orchestration = new OrchestrationService(
      host.storagePath,
      new OrchestrationExecution(host),
    );
    await orchestration.load();
    host.lifetime.defer(() => orchestration.close());
    const commands: PluginCommandContribution[] = settingsCommands(
      host,
      store,
      manifest.declarations.provides.commands
        .filter((command) => command.id.startsWith("yomni.agents.settings."))
        .map((command) => ({ ...command, visibility: "private" as const })),
    );
    for (const definition of manifest.declarations.provides.commands.filter(
      (c) => c.id.startsWith(orchestrationPrefix),
    )) {
      commands.push({
        ...definition,
        visibility: "private",
        async run(input, execution) {
          const scope = teamScope(execution.context);
          const action = definition.id.slice(orchestrationPrefix.length);
          if (action === "mutate")
            return orchestration.mutate(
              scope,
              input as Parameters<typeof orchestration.mutate>[1],
              true,
            );
          if (action === "open")
            return orchestration.open(
              scope,
              (input as { taskId: string }).taskId,
            );
          await orchestration.roles(scope);
          if (action === "peers") return orchestration.peers.view(scope);
          if (action === "pairing")
            return orchestration.peers.pair(scope, input as PairAction);
          return orchestration.snapshot(scope);
        },
      });
    }
    const tools: ToolContribution[] = manifest.tools.map((definition) => ({
      definition: {
        ...definition,
        contextCategory: "agents",
        requiredPermissions: definition.requiredPermissions,
      },
      async execute(input, context) {
        if (definition.id === "agent_worker_event") {
          if (!context.toolCallId)
            throw new Error("Use the active worker conversation.");
          return orchestration.worker(
            teamScope(context),
            input as Parameters<typeof orchestration.worker>[1],
            context.runId + "/" + context.toolCallId,
          );
        }
        if (definition.id === "agent_orchestrate") {
          const scope = teamScope(context);
          const action = input as { type: string };
          if (action.type === "read" || action.type === "peers") {
            const roles = await orchestration.roles(scope);
            return action.type === "read"
              ? { ...orchestration.snapshot(scope), roles }
              : { peers: orchestration.peers.view(scope).peers };
          }
          if (!context.toolCallId)
            throw new Error("Use the active team conversation.");
          return orchestration.mutate(scope, {
            ...(input as Parameters<typeof orchestration.mutate>[1]),
            requestId: context.runId + "/" + context.toolCallId,
          });
        }
        const runs = delegation(host, context);
        const request = executionContext(context);
        const value = input as {
          roleId: string;
          task: string;
          mode?: "foreground" | "background";
          ids: string[];
          timeoutMs?: number;
          id: string;
        };
        switch (definition.id) {
          case "agent_roles":
            return {
              roles: describeRoles(await runs.roles(request)),
            };
          case "agent_spawn": {
            const role = (await runs.roles(request)).find(
              (role) => role.id === value.roleId,
            );
            if (!role)
              throw new Error("当前团队没有此成员，请先调用 agent_roles");
            return runs.spawn(
              request,
              { ...role, mode: value.mode ?? "background" },
              value.task,
            );
          }
          case "agent_list":
            return { tasks: await runs.list(request) };
          case "agent_wait":
            return {
              tasks: await runs.wait(request, value.ids, value.timeoutMs),
            };
          case "agent_stop":
            await runs.stop(request, value.id);
            return { stopped: true };
          default:
            throw new Error("Unknown tool");
        }
      },
    }));
    return {
      commands: manifest.declarations.provides.commands.map(
        ({ id }) => commands.find((command) => command.id === id)!,
      ),
      tools,
      slotContributions: orchestrationSlotContributions,
      renderers: orchestrationRenderers(host, (context) =>
        orchestration.roles(teamScope(context)).catch(() => []),
      ),
      services: {
        "yomni.agents.source": createExecutorSource(host, {
          subscribe: (listener, scope) =>
            store.onChanged((projectId) => {
              if (projectId === null || projectId === scope.projectId)
                listener();
            }),
          list: async (scope) => ({
            title: "Agents",
            settings: true,
            items: store
              .snapshot(scope.projectId ?? null)
              .rows.filter((row) => !row.archived)
              .map(({ id, name, description, kind, icon }) => ({
                id,
                name,
                description,
                kind,
                ...(icon ? { icon } : {}),
              })),
          }),
          resolve: async (id, scope) => store.resolve(scope.projectId, id),
        }),
      },
      settings: {
        commands: commands
          .filter((command) => command.id.startsWith("yomni.agents.settings."))
          .map((command) => command.id),
      },
    };
  };

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
