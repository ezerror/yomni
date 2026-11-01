import type { PluginContext } from "@anypal/contracts/plugin";
import type { AgentPluginCapabilities } from "@anypal/plugin-sdk/agent";

import type {
  PluginModule,
  ToolContribution,
  PluginCommandContribution,
} from "@anypal/contracts";
import manifest from "../pal-manifest.json";
import { AgentStore } from "./store.ts";
import { settingsCommands } from "./ui.ts";
import { describeRoles } from "./role-catalog.ts";

type DomainPluginContext = PluginContext & AgentPluginCapabilities;

export const activate: PluginModule<DomainPluginContext>["activate"] = async (
  host,
) => {
  const store = new AgentStore(host.storagePath);
  await store.load();
  const commands: PluginCommandContribution[] = [
    ...manifest.declarations.provides.commands
      .filter((command) => !command.id.startsWith("pal.agents.settings."))
      .map(
        (command): PluginCommandContribution => ({
          ...command,
          visibility: "private",
          run: (input, execution) => {
            const projectId = execution.context.projectId;
            if (!projectId) throw new Error("请先选择项目");
            return command.id === "pal.agents.resolve"
              ? store.resolve(projectId, (input as { id: string }).id)
              : store
                  .snapshot(projectId)
                  .rows.filter((row) => !row.archived)
                  .map(({ id, name, description, kind, icon }) => ({
                    id,
                    name,
                    description,
                    kind,
                    ...(icon ? { icon } : {}),
                  }));
          },
        }),
      ),
    ...settingsCommands(
      host,
      store,
      manifest.declarations.provides.commands
        .filter((command) => command.id.startsWith("pal.agents.settings."))
        .map((command) => ({ ...command, visibility: "private" as const })),
    ),
  ];
  const tools: ToolContribution[] = manifest.tools.map((definition) => ({
    definition: {
      ...definition,
      contextCategory: "agents",
      requiredPermissions: ["pal.runs.delegate"],
    },
    async execute(input, context) {
      if (!host.delegation) throw new Error("请更新宿主以使用团队功能");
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
            roles: describeRoles(await host.delegation.roles!(context)),
          };
        case "agent_spawn": {
          const role = (await host.delegation.roles!(context)).find(
            (role) => role.id === value.roleId,
          );
          if (!role)
            throw new Error("当前团队没有此成员，请先调用 agent_roles");
          return host.delegation.spawn(
            context,
            { ...role, mode: value.mode ?? "background" },
            value.task,
          );
        }
        case "agent_list":
          return { tasks: await host.delegation.list(context) };
        case "agent_wait":
          return {
            tasks: await host.delegation.wait(
              context,
              value.ids,
              value.timeoutMs,
            ),
          };
        case "agent_stop":
          await host.delegation.stop(context, value.id);
          return { stopped: true };
        default:
          throw new Error("Unknown tool");
      }
    },
  }));
  return {
    commands,
    tools,
    slotContributions: manifest.declarations.consumes.slots,
    settings: {
      commands: commands
        .filter((command) => command.id.startsWith("pal.agents.settings."))
        .map((command) => command.id),
    },
  };
};
