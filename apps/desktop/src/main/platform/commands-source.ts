import { z } from "zod";
import type { PluginSource } from "@anypal/plugin-host";
import type {
  ServiceCallContext,
  PluginCommandDescriptor,
  PluginAccessDefinition,
} from "@anypal/contracts";
import {
  COMMANDS_QUERY_CONTRACT,
  COMMANDS_INVOCATIONS_CONTRACT,
  COMMANDS_READ_PERMISSION as READ,
  COMMANDS_INVOKE_PERMISSION as INVOKE,
  type CommandInvocation,
  type CommandMenuInvocation,
} from "@anypal/contracts/commands";
export const COMMANDS_OWNER = "pal.commands";
export function commandsSource(ports: {
  list(context: ServiceCallContext): readonly PluginCommandDescriptor[];
  executeMenu(
    input: CommandMenuInvocation,
    context: ServiceCallContext,
  ): Promise<void>;
  execute(
    input: CommandInvocation,
    context: ServiceCallContext,
  ): Promise<unknown>;
}): PluginSource {
  const permissions = [
    {
      id: READ,
      title: "Read available commands",
      description: "Read commands published by enabled plugins",
      scope: "global" as const,
    },
    {
      id: INVOKE,
      title: "Invoke native UI commands",
      description:
        "Invoke a published menu or registered native action from the calling window",
      scope: "global" as const,
    },
  ];
  const group = {
    id: COMMANDS_OWNER,
    title: "Plugin commands",
    locales: { zh: { title: "插件命令" } },
  };
  const access = (
    id: string,
    permission: (typeof permissions)[number],
    target: PluginAccessDefinition["target"],
  ): PluginAccessDefinition => ({
    id,
    title: permission.title,
    description: permission.description,
    group,
    effect: permission.id === READ ? "read" : "write",
    scope: "global",
    target,
    locales: {
      zh: {
        title: permission.id === READ ? "读取可用命令" : "调用界面命令",
        description:
          permission.id === READ
            ? "读取已启用插件发布的命令"
            : "从调用窗口执行已发布的菜单或已登记的原生操作",
      },
    },
  });
  const query = `${COMMANDS_OWNER}.query`,
    invocations = `${COMMANDS_OWNER}.invocations`;
  const invocation = z
    .object({
      id: z.string().min(1),
      input: z.unknown().optional(),
      workspacePath: z.string().optional(),
      locale: z.string().optional(),
    })
    .strict();
  return {
    manifest: {
      id: COMMANDS_OWNER,
      name: "Plugin commands",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [READ, INVOKE],
      contributions: ["permissions", "services"],
      provides: {
        [query]: COMMANDS_QUERY_CONTRACT,
        [invocations]: COMMANDS_INVOCATIONS_CONTRACT,
      },
      declarations: {
        provides: {
          permissions,
          access: [
            ...permissions.map((permission) =>
              access(permission.id, permission, {
                kind: "permission",
                id: permission.id,
              }),
            ),
            access(`${COMMANDS_OWNER}.list`, permissions[0]!, {
              kind: "service-method",
              contract: COMMANDS_QUERY_CONTRACT.contract,
              operation: "list",
            }),
            ...["execute", "executeMenu"].map((operation) =>
              access(
                `${COMMANDS_OWNER}.${operation === "executeMenu" ? "execute-menu" : operation}`,
                permissions[1]!,
                {
                  kind: "service-method",
                  contract: COMMANDS_INVOCATIONS_CONTRACT.contract,
                  operation,
                },
              ),
            ),
          ],
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        permissions,
        services: {
          [query]: {
            ...COMMANDS_QUERY_CONTRACT,
            methods: {
              list: {
                requiredPermissions: [READ],
                call: async (input, context) => {
                  z.object({}).strict().parse(input);
                  return ports.list(context);
                },
              },
            },
          },
          [invocations]: {
            ...COMMANDS_INVOCATIONS_CONTRACT,
            methods: {
              executeMenu: {
                requiredPermissions: [INVOKE],
                call: async (input, context) => {
                  const value = invocation
                    .omit({ input: true, workspacePath: true })
                    .parse(input);
                  return ports.executeMenu(
                    {
                      id: value.id,
                      ...(value.locale === undefined
                        ? {}
                        : { locale: value.locale }),
                    },
                    context,
                  );
                },
              },
              execute: {
                requiredPermissions: [INVOKE],
                call: async (input, context) => {
                  const value = invocation.parse(input);
                  return ports.execute(
                    {
                      id: value.id,
                      input: value.input,
                      ...(value.workspacePath === undefined
                        ? {}
                        : { workspacePath: value.workspacePath }),
                      ...(value.locale === undefined
                        ? {}
                        : { locale: value.locale }),
                    },
                    context,
                  );
                },
              },
            },
          },
        },
      }),
    }),
  };
}
