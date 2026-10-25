import { z } from "zod";
import {
  WORKSPACE_BINDING_CONTRACT,
  type PluginAccessDefinition,
  type PluginPermissionDefinition,
  type PluginServiceMethod,
  type ServiceCallContext,
} from "@anypal/contracts";
import type { PluginSource } from "@anypal/plugin-host";
import type { WorkspaceBindingService } from "../../services/workspace-binding-service";

const OWNER = "pal.app-workspaces";
const READ = `${OWNER}.read`;
const WRITE = `${OWNER}.write`;
const project = z.string().min(1).max(80);
const session = z.string().uuid();
const path = z.string().min(1).max(4096);
const resource = z
  .object({ resourceId: z.string().min(1).max(160), path })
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
  timeoutMs: 60000,
  call,
});

/** Built-in conversation binding provider, independent of resource owners. */
export function workspaceBindingsSource(
  bindings: WorkspaceBindingService,
): PluginSource {
  const permissions: readonly PluginPermissionDefinition[] = [
    {
      id: READ,
      title: "读取工作区占用",
      description: "查询对话使用的工作目录",
      scope: "project",
    },
    {
      id: WRITE,
      title: "切换对话工作区",
      description: "绑定对话工作区并协调移除",
      scope: "project",
    },
  ];
  const readMethods = ["snapshot"];
  const writeMethods = [
    "bind",
    "createConversation",
    "prepareRemoval",
    "finishRemoval",
    "cancelRemoval",
  ];
  const access: PluginAccessDefinition[] = [
    ...readMethods.map(
      (operation): PluginAccessDefinition => ({
        id: `${OWNER}.${operation}`,
        title: operation,
        description: `Conversation workspace: ${operation}`,
        effect: "read",
        scope: "project",
        target: {
          kind: "service-method",
          contract: WORKSPACE_BINDING_CONTRACT.contract,
          operation,
        },
      }),
    ),
    ...writeMethods.map(
      (operation): PluginAccessDefinition => ({
        id: `${OWNER}.${operation}`,
        title: operation,
        description: `Conversation workspace: ${operation}`,
        effect: "write",
        scope: "project",
        target: {
          kind: "service-method",
          contract: WORKSPACE_BINDING_CONTRACT.contract,
          operation,
        },
      }),
    ),
    {
      id: `${OWNER}.changed`,
      title: "对话工作区变化",
      description: "订阅对话绑定变化",
      effect: "observe",
      scope: "project",
      target: {
        kind: "service-event",
        contract: WORKSPACE_BINDING_CONTRACT.contract,
        operation: "changed",
      },
    },
  ];
  return {
    manifest: {
      id: OWNER,
      name: "Conversation workspaces",
      apiVersion: 1,
      version: "1.0.0",
      main: "embedded",
      activationScope: "global",
      category: "system",
      permissions: [READ, WRITE],
      contributions: ["permissions"],
      declarations: { provides: { permissions, access } },
      provides: { [`${OWNER}.bindings`]: WORKSPACE_BINDING_CONTRACT },
    },
    async load() {
      return {
        async activate() {
          return {
            permissions,
            services: {
              [`${OWNER}.bindings`]: {
                ...WORKSPACE_BINDING_CONTRACT,
                methods: {
                  snapshot: method(READ, async (raw, context) => {
                    const value = z
                      .object({
                        projectId: project,
                        paths: z.array(path).max(256),
                        sessionId: session.optional(),
                      })
                      .strict()
                      .parse(raw);
                    selectedProject(value.projectId, context);
                    return bindings.snapshot(
                      value.projectId,
                      value.paths,
                      value.sessionId,
                    );
                  }),
                  bind: method(WRITE, async (raw, context) => {
                    const value = z
                      .object({
                        projectId: project,
                        sessionId: session,
                        resource: resource.nullable(),
                      })
                      .strict()
                      .parse(raw);
                    selectedProject(value.projectId, context);
                    if (
                      context.sessionId &&
                      context.sessionId !== value.sessionId
                    )
                      throw new Error("Conversation scope mismatch");
                    return bindings.bind(
                      value.projectId,
                      value.sessionId,
                      value.resource ?? undefined,
                    );
                  }),
                  createConversation: method(WRITE, async (raw, context) => {
                    const value = z
                      .object({ projectId: project, resource })
                      .strict()
                      .parse(raw);
                    selectedProject(value.projectId, context);
                    return bindings.createConversation(
                      value.projectId,
                      value.resource,
                    );
                  }),
                  prepareRemoval: method(WRITE, async (raw, context) => {
                    const value = z
                      .object({ projectId: project, path })
                      .strict()
                      .parse(raw);
                    return bindings.prepareRemoval(
                      selectedProject(value.projectId, context),
                      value.path,
                      context.caller,
                    );
                  }),
                  finishRemoval: method(WRITE, async (raw, context) => {
                    const value = z
                      .object({ projectId: project, path })
                      .strict()
                      .parse(raw);
                    return bindings.finishRemoval(
                      selectedProject(value.projectId, context),
                      value.path,
                      context.caller,
                    );
                  }),
                  cancelRemoval: method(WRITE, async (raw, context) => {
                    const value = z
                      .object({ projectId: project, path })
                      .strict()
                      .parse(raw);
                    return bindings.cancelRemoval(
                      selectedProject(value.projectId, context),
                      value.path,
                      context.caller,
                    );
                  }),
                },
                events: {
                  changed: {
                    requiredPermissions: [READ],
                    timeoutMs: 60000,
                    subscribe(emit, context) {
                      return bindings.onChanged((projectId) => {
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
