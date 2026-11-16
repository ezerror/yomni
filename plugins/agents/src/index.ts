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

type DomainPluginContext = PluginContext;

const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    const store = new AgentStore(host.storagePath);
    await store.load();
    const commands: PluginCommandContribution[] = settingsCommands(
      host,
      store,
      manifest.declarations.provides.commands
        .filter((command) => command.id.startsWith("yomni.agents.settings."))
        .map((command) => ({ ...command, visibility: "private" as const })),
    );
    const tools: ToolContribution[] = manifest.tools.map((definition) => ({
      definition: {
        ...definition,
        contextCategory: "agents",
        requiredPermissions: ["yomni.runs.delegate"],
      },
      async execute(input, context) {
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
      commands,
      tools,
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
