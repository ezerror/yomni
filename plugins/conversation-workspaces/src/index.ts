import { z } from "zod";
import {
  WORKSPACE_BINDING_CONTRACT,
  type PluginPermissionDefinition,
  type PluginServiceMethod,
  type ServiceCallContext,
} from "@yomni/contracts";

import { WorkspaceBindingService } from "./owner";
import { HostError } from "./workspace-error";
import type { PluginModule } from "@yomni/contracts";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import manifest from "../yomni-manifest.json";
const OWNER = "yomni.app-workspaces";
const READ = `${OWNER}.read`,
  WRITE = `${OWNER}.write`;
const project = z.string().min(1).max(80);
const session = z.string().uuid();
const path = z.string().min(1).max(4096);
const resource = z
  .object({ resourceId: z.string().min(1).max(160), path })
  .strict();
const selectedProject = (
  value: string | undefined,
  context: ServiceCallContext,
) => {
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

export const activate: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  const service = (alias: string) => {
    const handle = host.services?.[alias];
    if (!handle)
      throw new Error(
        "Enable the conversation and workspace providers before using working directories",
      );
    return handle;
  };
  const optionalService = async (alias: string, contract: string) => {
    const bound = host.services?.[alias];
    if (bound) return bound;
    for (const entry of host.catalog?.list() ?? []) {
      if (!entry.enabled || (!entry.available && !entry.demandable)) continue;
      for (const [id, definition] of Object.entries(
        entry.manifest.provides ?? {},
      )) {
        if (definition.contract === contract && definition.apiVersion === 1)
          return host.selectService?.(alias, {
            provider: entry.manifest.id,
            service: id,
          });
      }
    }
    return undefined;
  };
  const workflow = conversationWorkflowClient({
    query: service("workflowQuery"),
    write: service("workflowWrite"),
  });
  const resources = new WorkspaceResourceClient(service("resources"));
  const bindings = new WorkspaceBindingService(
    workflow,
    resources,
    async (sessionId) => {
      const handle = await optionalService(
        "nativeFrames",
        "yomni.platform.ui-native-bindings",
      );
      if (!handle) return false;
      const values = (await handle.call("list", {})) as readonly {
        capability: string;
        sessionId?: string;
      }[];
      return values.some(
        (item) =>
          item.capability === "terminal" && item.sessionId === sessionId,
      );
    },
  );
  host.lifetime.defer(() => bindings.close());
  const resolveContext = async (input: {
    projectId?: string;
    sessionId?: string;
  }) => {
    const conversation = input.sessionId
      ? await workflow.getWorkspaceMetadata(
          input.sessionId as import("@yomni/contracts").SessionId,
        )
      : null;
    if (input.sessionId && !conversation)
      throw new HostError(
        "NOT_FOUND",
        "conversation-workspace",
        "The conversation is unavailable. Refresh and try again.",
        false,
      );
    if (
      input.projectId &&
      conversation &&
      conversation.projectId !== input.projectId
    )
      throw new Error("Conversation scope changed. Open it again.");
    const projectId = conversation?.projectId ?? input.projectId;
    let binding = conversation?.workspaceBinding;
    if (!binding && conversation?.parentSessionId)
      binding = (
        await workflow.getWorkspaceMetadata(conversation.parentSessionId)
      )?.workspaceBinding;
    const task = conversation?.scheduledWorkspace;
    let path: string | undefined;
    if (task) path = task.released ? undefined : task.path;
    else if (binding)
      path = await bindings.resolveBinding(
        projectId,
        binding.resourceId,
        binding.path,
      );
    else if (projectId) {
      const projects = await optionalService(
        "projects",
        "yomni.projects.catalog",
      );
      const project = (await projects?.call("get", {
        id: projectId,
      })) as { path?: string };
      path = project?.path;
    }
    return {
      ...(projectId ? { projectId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(path ? { path } : {}),
      source: task
        ? "task"
        : binding
          ? "resource"
          : projectId
            ? "project"
            : "session",
    };
  };
  // Controls mounting together need the same workspace, but each makes its own UI request.
  // Share only pending reads so subsequent requests still see binding and project changes.
  const pendingContexts = new Map<string, ReturnType<typeof resolveContext>>();
  const permissions = manifest.declarations.provides
    .permissions as readonly PluginPermissionDefinition[];
  const services = {
    [`${OWNER}.bindings`]: {
      ...WORKSPACE_BINDING_CONTRACT,
      methods: {
        ensure: method(WRITE, async (raw, context) => {
          const value = z
            .object({ projectId: project.optional(), sessionId: session })
            .strict()
            .parse(raw);
          selectedProject(value.projectId, context);
          return bindings.ensure(value.projectId, value.sessionId, async () => {
            let resource;
            if (value.projectId) {
              const projects = await optionalService(
                "projects",
                "yomni.projects.catalog",
              );
              if (!projects)
                throw new Error(
                  "Enable the project provider or choose an independent conversation.",
                );
              const project = (await projects.call("get", {
                id: value.projectId,
              })) as { path: string };
              resource = await resources.register({ path: project.path });
            } else resource = await resources.allocate();
            return { resourceId: resource.id, path: resource.path };
          });
        }),
        resolve: method(READ, async (raw) => {
          const input = z
            .object({
              resourceId: z.string().min(1),
              path: z.string().optional(),
            })
            .strict()
            .parse(raw);
          return bindings.resolveBinding(
            undefined,
            input.resourceId,
            input.path ?? "",
          );
        }),
        context: method(READ, async (raw) => {
          const input = z
            .object({
              projectId: project.optional(),
              sessionId: session.optional(),
            })
            .strict()
            .parse(raw);
          const key = JSON.stringify([input.projectId, input.sessionId]);
          const pending = pendingContexts.get(key);
          if (pending) return pending;
          const resolution = resolveContext({
            ...(input.projectId ? { projectId: input.projectId } : {}),
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          }).finally(() => {
            pendingContexts.delete(key);
          });
          pendingContexts.set(key, resolution);
          return resolution;
        }),
        snapshot: method(READ, async (raw, context) => {
          const value = z
            .object({
              projectId: project.optional(),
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
              projectId: project.optional(),
              sessionId: session,
              resource: resource.nullable(),
            })
            .strict()
            .parse(raw);
          selectedProject(value.projectId, context);
          return bindings.bind(
            value.projectId,
            value.sessionId,
            value.resource ?? undefined,
          );
        }),
        createConversation: method(WRITE, async (raw, context) => {
          const value = z
            .object({ projectId: project.optional(), resource })
            .strict()
            .parse(raw);
          selectedProject(value.projectId, context);
          return bindings.createConversation(value.projectId, value.resource);
        }),
        ...Object.fromEntries(
          ["prepareRemoval", "finishRemoval", "cancelRemoval"].map(
            (operation) => [
              operation,
              method(WRITE, async (raw, context) => {
                const value = z
                  .object({ projectId: project.optional(), path })
                  .strict()
                  .parse(raw);
                return bindings[
                  operation as
                    "prepareRemoval" | "finishRemoval" | "cancelRemoval"
                ](
                  selectedProject(value.projectId, context),
                  value.path,
                  context.caller,
                );
              }),
            ],
          ),
        ),
      },
      events: {
        changed: {
          requiredPermissions: [READ],
          subscribe: (emit: (value: unknown) => void) =>
            bindings.onChanged((projectId) =>
              emit({ ...(projectId ? { projectId } : {}) }),
            ),
        },
      },
    },
  };
  return { permissions, services };
};
