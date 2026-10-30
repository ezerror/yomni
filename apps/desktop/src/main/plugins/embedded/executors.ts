import {
  EXECUTOR_CATALOG_CONTRACT,
  EXECUTOR_SOURCE_SLOT,
  type PluginKindDefinition,
  type PluginSlotDefinition,
  type ToolContext,
} from "@anypal/contracts";
import type { PluginSource } from "@anypal/plugin-host";
import type { ExecutorCatalogService } from "../../services/executor-catalog-service";
import { accessGroup, describeAccess } from "./access-presentation";
import { z } from "zod";
export const EXECUTOR_OWNER = "pal.app-executors";
export const EXECUTOR_READ = `${EXECUTOR_OWNER}.read`;
const GROUP = accessGroup("pal.agents", "Agents and teams", "智能体与团队");
const kinds: readonly PluginKindDefinition[] = [
  {
    id: `${EXECUTOR_OWNER}.source`,
    version: 1,
    mode: "data",
    contextSchema: {
      type: "object",
      properties: { projectId: { type: "string" } },
      required: ["projectId"],
      additionalProperties: false,
    },
    contentSchema: {
      type: "object",
      required: ["list", "resolve", "title"],
      additionalProperties: false,
      properties: {
        list: { type: "string" },
        resolve: { type: "string" },
        title: { type: "string" },
        panelId: { type: "string" },
        settings: { type: "boolean" },
      },
    },
  },
];
const slots: readonly PluginSlotDefinition[] = [
  {
    id: EXECUTOR_SOURCE_SLOT,
    version: 1,
    kind: { id: `${EXECUTOR_OWNER}.source`, version: 1 },
  },
];
const permissions = [
  {
    id: EXECUTOR_READ,
    title: "读取会话执行者",
    description: "查询当前项目可用的智能体与团队",
    scope: "project" as const,
  },
];
const commands = ["list", "resolve"].map((operation) => ({
  id: `${EXECUTOR_OWNER}.${operation}`,
  title: "默认助手",
  requiredPermissions: [],
  readOnly: true,
  visibility: "private" as const,
  inputSchema: { type: "object" },
}));
const contributions = [
  {
    id: `${EXECUTOR_OWNER}.default`,
    target: { slot: EXECUTOR_SOURCE_SLOT, version: 1 },
    content: { title: "PAL", list: commands[0]!.id, resolve: commands[1]!.id },
    commands: commands.map((command) => command.id),
  },
];
export function executorSource(
  catalog: () => ExecutorCatalogService,
): PluginSource {
  return {
    manifest: {
      apiVersion: 1,
      id: EXECUTOR_OWNER,
      name: "Conversation executors",
      version: "1.0.0",
      main: "embedded",
      category: "system",
      activationScope: "global",
      permissions: [EXECUTOR_READ],
      contributions: [
        "permissions",
        "kinds",
        "slots",
        "slotContributions",
        "commands",
        "services",
      ],
      declarations: {
        provides: {
          permissions,
          kinds,
          slots,
          commands,
          access: [
            {
              id: EXECUTOR_READ,
              ...describeAccess(GROUP, [
                "Read available agents",
                "Read agents and teams available in the current project",
                "读取可用智能体",
                "读取当前项目可用的智能体与团队",
              ]),
              effect: "read",
              scope: "project",
              target: { kind: "permission", id: EXECUTOR_READ },
            },
            {
              id: `${EXECUTOR_OWNER}.list`,
              ...describeAccess(GROUP, [
                "List the default assistant",
                "Read the default PAL assistant entry",
                "列出默认助手",
                "读取 PAL 默认助手条目",
              ]),
              effect: "read",
              scope: "project",
              target: { kind: "command", id: `${EXECUTOR_OWNER}.list` },
            },
            {
              id: `${EXECUTOR_OWNER}.resolve`,
              ...describeAccess(GROUP, [
                "Read the default assistant",
                "Read the selected default assistant and its configuration revision",
                "读取默认助手",
                "读取所选默认助手及其配置版本",
              ]),
              effect: "read",
              scope: "project",
              target: { kind: "command", id: `${EXECUTOR_OWNER}.resolve` },
            },
            {
              id: `${EXECUTOR_OWNER}.catalog`,
              ...describeAccess(GROUP, [
                "List available agents and teams",
                "Read agent and team entries published by enabled sources",
                "列出可用智能体与团队",
                "读取已启用来源发布的智能体与团队条目",
              ]),
              effect: "read",
              scope: "project",
              target: {
                kind: "service-method",
                contract: EXECUTOR_CATALOG_CONTRACT.contract,
                operation: "list",
              },
            },
            {
              id: `${EXECUTOR_OWNER}.catalog.resolve`,
              ...describeAccess(GROUP, [
                "Resolve an agent or team",
                "Read a selected agent or team configuration from its enabled source",
                "解析智能体或团队",
                "从已启用的来源读取所选智能体或团队配置",
              ]),
              effect: "read",
              scope: "project",
              target: {
                kind: "service-method",
                contract: EXECUTOR_CATALOG_CONTRACT.contract,
                operation: "resolve",
              },
            },
          ],
        },
        consumes: { slots: contributions },
      },
      provides: { [`${EXECUTOR_OWNER}.catalog`]: EXECUTOR_CATALOG_CONTRACT },
    },
    async load() {
      return {
        async activate() {
          return {
            permissions,
            kinds,
            slots,
            slotContributions: contributions,
            commands: commands.map((command, index) => ({
              ...command,
              run: (input: unknown) => {
                const value = {
                  id: "default",
                  name: "PAL",
                  description: "使用当前模型开始对话",
                  kind: "default" as const,
                };
                if (!index) return [value];
                if ((input as { id?: string })?.id !== "default")
                  throw new Error("Unknown executor");
                return { ...value, revision: "1" };
              },
            })),
            services: {
              [`${EXECUTOR_OWNER}.catalog`]: {
                ...EXECUTOR_CATALOG_CONTRACT,
                methods: {
                  list: {
                    requiredPermissions: [EXECUTOR_READ],
                    async call(input, scope) {
                      const projectId = (input as { projectId?: string })
                        ?.projectId;
                      if (
                        !projectId ||
                        (scope.projectId && scope.projectId !== projectId)
                      )
                        throw new Error("Project scope mismatch");
                      return catalog().list({
                        projectId,
                        sessionId: "",
                        runId: "",
                        signal: scope.signal,
                      } satisfies ToolContext);
                    },
                  },
                  resolve: {
                    requiredPermissions: [EXECUTOR_READ],
                    async call(input, scope) {
                      const value = z
                        .object({
                          reference: z
                            .object({
                              source: z.string().min(1).max(160),
                              id: z.string().min(1).max(64),
                            })
                            .strict(),
                          projectId: z.string().min(1).max(80),
                          sessionId: z.string().uuid().optional(),
                        })
                        .strict()
                        .parse(input);
                      if (
                        (scope.projectId &&
                          scope.projectId !== value.projectId) ||
                        (value.sessionId && value.sessionId !== scope.sessionId)
                      )
                        throw new Error("Executor scope mismatch");
                      scope.signal.throwIfAborted();
                      return catalog().resolve(value.reference, {
                        projectId: value.projectId,
                        sessionId: scope.sessionId ?? "",
                        runId: "",
                        signal: scope.signal,
                      } satisfies ToolContext);
                    },
                  },
                },
              },
            },
          };
        },
      };
    },
  };
}
