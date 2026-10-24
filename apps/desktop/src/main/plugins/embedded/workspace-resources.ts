import { z } from "zod";
import {
  WORKSPACE_RESOURCE_CONTRACT,
  type PluginAccessDefinition,
  type PluginPermissionDefinition,
  type PluginServiceMethod,
  type ServiceCallContext,
} from "@pal/contracts";
import type { PluginSource } from "@pal/plugin-host";
import type { WorkspaceResourceService } from "../../services/workspace-resource-service";

const OWNER = "pal.app-workspaces";
const READ = `${OWNER}.read`;
const WRITE = `${OWNER}.write`;
const project = z.string().min(1).max(80);
const id = z.string().uuid();
const resource = z.object({ projectId: project, id }).strict();
const register = z
  .object({
    projectId: project,
    path: z.string().min(1).max(4096),
    label: z.string().trim().min(1).max(80),
  })
  .strict();
const binding = z
  .object({ projectId: project, sessionId: id, resourceId: id.nullable() })
  .strict();
const selectedProject = (value: string, context: ServiceCallContext) => {
  if (context.projectId && context.projectId !== value)
    throw new Error("Project scope mismatch");
  return value;
};
const method = (
  permission: string,
  call: PluginServiceMethod["call"],
): PluginServiceMethod => ({
  requiredPermissions: [permission],
  timeoutMs: 120000,
  call,
});

/** Built-in provider of the same public resource contract used by plugins. */
export function workspaceResourcesSource(
  workspaces: WorkspaceResourceService,
): PluginSource {
  const permissions: readonly PluginPermissionDefinition[] = [
    {
      id: READ,
      title: "读取工作区资源",
      description: "查询项目工作区、使用情况及变化",
      scope: "project",
    },
    {
      id: WRITE,
      title: "管理工作区资源",
      description: "登记工作区并绑定对话",
      scope: "project",
    },
  ];
  const readMethods = ["list", "get"];
  const writeMethods = [
    "register",
    "bind",
    "createConversation",
    "prepareRemoval",
    "finishRemoval",
    "cancelRemoval",
  ];
  const access: PluginAccessDefinition[] = [
    ...readMethods.map((operation): PluginAccessDefinition => ({
      id: `${OWNER}.${operation}`,
      title: operation,
      description: `Workspace resource: ${operation}`,
      effect: "read",
      scope: "project",
      target: {
        kind: "service-method",
        contract: WORKSPACE_RESOURCE_CONTRACT.contract,
        operation,
      },
    })),
    ...writeMethods.map((operation): PluginAccessDefinition => ({
      id: `${OWNER}.${operation}`,
      title: operation,
      description: `Workspace resource: ${operation}`,
      effect: "write",
      scope: "project",
      target: {
        kind: "service-method",
        contract: WORKSPACE_RESOURCE_CONTRACT.contract,
        operation,
      },
    })),
    {
      id: `${OWNER}.changed`,
      title: "工作区资源变化",
      description: "订阅工作区登记和绑定变化",
      effect: "observe",
      scope: "project",
      target: {
        kind: "service-event",
        contract: WORKSPACE_RESOURCE_CONTRACT.contract,
        operation: "changed",
      },
    },
  ];
  return {
    manifest: {
      id: OWNER,
      name: "Workspaces",
      apiVersion: 1,
      version: "1.0.0",
      main: "embedded",
      activationScope: "global",
      category: "system",
      permissions: [READ, WRITE],
      contributions: ["permissions"],
      declarations: { provides: { permissions, access } },
      provides: { [`${OWNER}.resources`]: WORKSPACE_RESOURCE_CONTRACT },
    },
    async load() {
      return {
        async activate() {
          return {
            permissions,
            services: {
              [`${OWNER}.resources`]: {
                ...WORKSPACE_RESOURCE_CONTRACT,
                methods: {
                  list: method(READ, async (raw, context) => {
                    const value = z
                      .object({ projectId: project })
                      .strict()
                      .parse(raw);
                    return workspaces.list(
                      selectedProject(value.projectId, context),
                    );
                  }),
                  get: method(READ, async (raw, context) => {
                    const value = resource.parse(raw);
                    return workspaces.get(
                      selectedProject(value.projectId, context),
                      value.id,
                    );
                  }),
                  register: method(WRITE, async (raw, context) => {
                    const value = register.parse(raw);
                    selectedProject(value.projectId, context);
                    return workspaces.register(value, context.caller);
                  }),
                  bind: method(WRITE, async (raw, context) => {
                    const value = binding.parse(raw);
                    selectedProject(value.projectId, context);
                    if (
                      context.sessionId &&
                      context.sessionId !== value.sessionId
                    )
                      throw new Error("Conversation scope mismatch");
                    return workspaces.bind(
                      value.projectId,
                      value.sessionId,
                      value.resourceId ?? undefined,
                    );
                  }),
                  createConversation: method(WRITE, async (raw, context) => {
                    const value = z
                      .object({ projectId: project, resourceId: id })
                      .strict()
                      .parse(raw);
                    selectedProject(value.projectId, context);
                    return workspaces.createConversation(
                      value.projectId,
                      value.resourceId,
                    );
                  }),
                  prepareRemoval: method(WRITE, async (raw, context) => {
                    const value = resource.parse(raw);
                    return workspaces.prepareRemoval(
                      selectedProject(value.projectId, context),
                      value.id,
                      context.caller,
                    );
                  }),
                  finishRemoval: method(WRITE, async (raw, context) => {
                    const value = resource.parse(raw);
                    return workspaces.finishRemoval(
                      selectedProject(value.projectId, context),
                      value.id,
                      context.caller,
                    );
                  }),
                  cancelRemoval: method(WRITE, async (raw, context) => {
                    const value = resource.parse(raw);
                    return workspaces.cancelRemoval(
                      selectedProject(value.projectId, context),
                      value.id,
                      context.caller,
                    );
                  }),
                },
                events: {
                  changed: {
                    requiredPermissions: [READ],
                    timeoutMs: 60000,
                    subscribe(emit, context) {
                      return workspaces.onChanged((projectId) => {
                        if (
                          !context.signal.aborted &&
                          (!context.projectId ||
                            context.projectId === projectId)
                        )
                          emit({ projectId });
                      });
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
