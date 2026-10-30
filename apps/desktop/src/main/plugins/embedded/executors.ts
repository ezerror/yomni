import {
  EXECUTOR_CATALOG_CONTRACT,
  EXECUTOR_SOURCE_SLOT,
  type PluginKindDefinition,
  type PluginSlotDefinition,
  type ToolContext,
} from "@anypal/contracts";
import type { PluginSource } from "@anypal/plugin-host";
import type { ExecutorCatalogService } from "../../services/executor-catalog-service";
import { z } from "zod";
export const EXECUTOR_OWNER = "pal.app-executors";
export const EXECUTOR_READ = `${EXECUTOR_OWNER}.read`;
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
          access: ["list", "resolve"].map((operation) => ({
            id:
              operation === "list"
                ? `${EXECUTOR_OWNER}.catalog`
                : `${EXECUTOR_OWNER}.resolve`,
            title: "读取智能体目录",
            description: "查询智能体与团队",
            effect: "read",
            scope: "project",
            target: {
              kind: "service-method",
              contract: EXECUTOR_CATALOG_CONTRACT.contract,
              operation,
            },
          })),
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
