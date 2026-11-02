import { workspaceServices } from "@anypal/plugin-sdk/workspace-services";
import { z } from "zod";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
  ServiceCallContext,
  ServiceCallScope,
} from "@anypal/contracts/plugin";
import type {
  ToolContext,
  ToolContribution,
  ToolDefinition,
  SessionId,
} from "@anypal/contracts";
import {
  SKILL_CATALOG_CONTRACT,
  SKILL_INSTRUCTIONS_CONTRACT,
  SKILL_MANAGEMENT_CONTRACT,
  SKILL_EXECUTE_TOOL,
  SKILL_RESOURCE_TOOL,
} from "@anypal/contracts/skills";
import { AGENT_SUPPORT_PROVIDER_CONTRACTS } from "@anypal/contracts/agent-support";
import { createToolProvider } from "@anypal/plugin-sdk/tool-provider";
import { conversationWorkflowClient } from "@anypal/plugin-sdk/conversation-workflow";
import { assertServiceCallPermissions } from "@anypal/plugin-sdk";
import manifest from "../pal-manifest.json";
import { SkillsOwner } from "./owner";
import { SkillInstaller } from "./installer";

const text = z.string().min(1).max(500);
const discovery = z
  .object({ workspaceResource: z.string().uuid().optional() })
  .strict();
const discoveryData = (input: unknown) => {
  const value = discovery.parse(input);
  return value.workspaceResource
    ? { workspaceResource: value.workspaceResource }
    : {};
};
const target = discovery
  .extend({
    id: text,
    revision: z.string().min(1).max(200).optional(),
    execution: z
      .object({
        runId: z
          .string()
          .regex(/^[a-zA-Z0-9._:-]{1,200}$/)
          .refine((value) => !value.includes("..")),
      })
      .strict()
      .optional(),
  })
  .strict();
const scopeDto = z
  .object({ projectId: text.optional(), sessionId: text.optional() })
  .strict();
function callScope(context: {
  projectId?: string;
  sessionId?: string;
  signal: AbortSignal;
}): ServiceCallScope {
  return {
    ...(context.projectId ? { projectId: context.projectId } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    signal: context.signal,
  };
}
function requestedScope(
  scope: { projectId?: string | undefined; sessionId?: string | undefined },
  context: ServiceCallContext,
) {
  if (
    (context.projectId && scope.projectId !== context.projectId) ||
    (context.sessionId && scope.sessionId !== context.sessionId)
  )
    throw new Error(
      "Choose the current project or conversation scope before changing skill settings",
    );
  return {
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
  };
}
function requirePermission(context: ServiceCallContext, permission: string) {
  const authority = context.callerAuthority;
  if (
    !authority?.available() ||
    !authority.grantedPermissions.includes(permission) ||
    (authority.permissionBudget &&
      !authority.permissionBudget.includes(permission)) ||
    authority.readOnly
  )
    throw new Error(
      "Grant network access before downloading a skill, or choose a local source",
    );
}
export const activate: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  const owner = new SkillsOwner(host),
    installer = new SkillInstaller(host, owner);
  await owner.initialize();
  host.signal.throwIfAborted();
  const pending = new Set<Promise<unknown>>();
  const flush = async () => {
    while (pending.size) await Promise.allSettled([...pending]);
  };
  host.lifetime.finalize(flush);
  host.lifetime.defer(async () => {
    await installer.close();
    await owner.close();
  });
  function track<T>(work: Promise<T>): Promise<T> {
    pending.add(work);
    void work.then(
      () => pending.delete(work),
      () => pending.delete(work),
    );
    return work;
  }
  const method = (
    permissions: readonly string[],
    call: PluginServiceMethod["call"],
    timeoutMs = 10000,
  ): PluginServiceMethod => ({
    requiredPermissions: permissions,
    timeoutMs,
    call: (input, context) =>
      track(
        Promise.resolve().then(() => {
          context.signal.throwIfAborted();
          host.signal.throwIfAborted();
          assertServiceCallPermissions(context, permissions, {
            readOnly: !permissions.some(
              (permission) =>
                permission === "pal.storage.write" ||
                permission === "pal.fs.write",
            ),
          });
          const authority = context.callerAuthority;
          if (!authority?.available())
            throw new Error("The calling plugin is no longer available");
          return host.withCallPolicy
            ? host.withCallPolicy(
                {
                  ...(authority.permissionBudget
                    ? { permissionBudget: authority.permissionBudget }
                    : {}),
                  ...(authority.readOnly ? { readOnly: true } : {}),
                },
                () => call(input, context),
              )
            : call(input, context);
        }),
      ),
  });
  async function contextDiscovery(context: {
    projectId?: string;
    sessionId?: string;
    signal: AbortSignal;
  }) {
    const query = host.services?.workflowQuery;
    if (!context.sessionId || !query) return {};
    const conversation = await conversationWorkflowClient(
      { query },
      callScope(context),
    ).get(context.sessionId as SessionId);
    if (!conversation || conversation.projectId !== context.projectId)
      return {};
    return conversation.workspaceBinding
      ? { workspaceResource: conversation.workspaceBinding.resourceId }
      : {};
  }
  const tools: ToolContribution[] = (
    manifest.tools as readonly ToolDefinition[]
  ).map((definition) => ({
    definition,
    ...(definition.id === SKILL_EXECUTE_TOOL
      ? { resultFormat: "text" as const }
      : {}),
    execute: async (raw, context: ToolContext) => {
      const input = raw as { skill: string; path?: string; offset?: number },
        discovered = await contextDiscovery(context),
        scope = callScope(context);
      return definition.id === SKILL_EXECUTE_TOOL
        ? owner.execute(input.skill, discovered, scope, {
            runId: context.runId,
          })
        : owner.resource(
            input.skill,
            input.path!,
            input.offset ?? 0,
            undefined,
            discovered,
            scope,
            { runId: context.runId },
          );
    },
  }));
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      "pal.skills.catalog": {
        ...SKILL_CATALOG_CONTRACT,
        methods: {
          list: method(["pal.skills.read"], async (input, context) =>
            owner.list(discoveryData(input), callScope(context)),
          ),
          refresh: method(["pal.skills.read"], async (input, context) =>
            owner.list(discoveryData(input), callScope(context)),
          ),
        },
      },
      "pal.skills.instructions": {
        ...SKILL_INSTRUCTIONS_CONTRACT,
        methods: {
          read: method(["pal.storage.read"], async (input, context) => {
            const value = target.parse(input);
            return owner.read(
              value.id,
              value.revision,
              value.workspaceResource
                ? { workspaceResource: value.workspaceResource }
                : {},
              callScope(context),
              value.execution,
            );
          }),
          resources: method(["pal.storage.read"], async (input, context) => {
            const value = target.parse(input);
            return owner.resources(
              value.id,
              value.revision,
              value.workspaceResource
                ? { workspaceResource: value.workspaceResource }
                : {},
              callScope(context),
              value.execution,
            );
          }),
          resource: method(["pal.storage.read"], async (input, context) => {
            const value = target
              .extend({
                path: z.string().min(1).max(4096),
                offset: z.number().int().nonnegative().default(0),
              })
              .strict()
              .parse(input);
            return owner.resource(
              value.id,
              value.path,
              value.offset,
              value.revision,
              value.workspaceResource
                ? { workspaceResource: value.workspaceResource }
                : {},
              callScope(context),
              value.execution,
            );
          }),
        },
      },
      "pal.skills.management": {
        ...SKILL_MANAGEMENT_CONTRACT,
        methods: {
          setEnabled: method(
            ["pal.skills.manage", "pal.storage.write"],
            async (input, context) => {
              const value = z
                .object({
                  ids: z.array(text).min(1).max(500),
                  enabled: z.boolean().nullable(),
                  scope: scopeDto,
                })
                .strict()
                .parse(input);
              await owner.preferences.setEnabled(
                value.ids,
                value.enabled,
                requestedScope(value.scope, context),
                context.signal,
              );
            },
          ),
          roots: method(["pal.skills.manage"], async (input, context) => {
            z.object({}).strict().parse(input);
            if (context.projectId || context.sessionId)
              throw new Error(
                "Open global skill settings to manage additional roots",
              );
            return owner.preferences.snapshot().roots;
          }),
          addRoot: method(
            ["pal.skills.manage", "pal.fs.read", "pal.storage.write"],
            async (input, context) => {
              const value = z
                .object({ path: z.string().min(1).max(4096) })
                .strict()
                .parse(input);
              if (context.projectId || context.sessionId)
                throw new Error(
                  "Open global skill settings to add a skill root",
                );
              return owner.addRoot(value.path, context.signal);
            },
          ),
          removeRoot: method(
            ["pal.skills.manage", "pal.storage.write"],
            async (input, context) => {
              const value = z.object({ id: text }).strict().parse(input);
              if (context.projectId || context.sessionId)
                throw new Error(
                  "Open global skill settings to remove a skill root",
                );
              await owner.preferences.update((draft) => {
                draft.roots = draft.roots.filter(
                  (root) => root.id !== value.id,
                );
              }, context.signal);
            },
          ),
          resolve: method(
            ["pal.skills.manage", "pal.fs.read", "pal.fs.write"],
            async (input, context) => {
              const value = z
                .object({
                  source: z.string().max(16000).optional(),
                  attachmentId: text.optional(),
                })
                .strict()
                .parse(input);
              if (
                /^https?:\/\//i.test(value.source ?? "") ||
                /^[\w.-]+\/[\w.-]+@/.test(value.source ?? "")
              )
                requirePermission(context, "pal.network.fetch");
              return installer.resolve(
                {
                  ...(value.source ? { source: value.source } : {}),
                  ...(value.attachmentId
                    ? { attachmentId: value.attachmentId }
                    : {}),
                },
                context.caller,
                context.ownerSignal!,
                callScope(context),
              );
            },
            120000,
          ),
          preview: method(["pal.skills.manage"], async (input, context) =>
            installer.preview(
              z.object({ id: text }).strict().parse(input).id,
              context.caller,
              context.ownerSignal!,
            ),
          ),
          install: method(
            [
              "pal.skills.manage",
              "pal.fs.read",
              "pal.fs.write",
              "pal.storage.write",
            ],
            async (input, context) => {
              const value = discovery
                .extend({
                  id: text,
                  activation: z.enum(["enable", "disabled"]).optional(),
                })
                .strict()
                .parse(input);
              if (
                !value.workspaceResource &&
                (context.projectId || context.sessionId)
              )
                throw new Error(
                  "Choose a workspace resource for this scoped installation, or open global skill settings",
                );
              return installer.install(
                value.id,
                {
                  ...(value.workspaceResource
                    ? { workspaceResource: value.workspaceResource }
                    : {}),
                  ...(value.activation ? { activation: value.activation } : {}),
                },
                context.caller,
                context.ownerSignal!,
                callScope(context),
              );
            },
            120000,
          ),
          forget: method(
            ["pal.skills.manage", "pal.storage.write"],
            async (input, context) => {
              const value = z.object({ id: text }).strict().parse(input);
              const record = owner.preferences
                .snapshot()
                .installed.find((entry) => entry.id === value.id);
              if (record) requestedScope(record.scope, context);
              await owner.preferences.update((draft) => {
                draft.installed = draft.installed.filter(
                  (entry) => entry.id !== value.id,
                );
              }, context.signal);
            },
          ),
        },
      },
      "pal.skills.tools": createToolProvider(host, tools),
      "pal.skills.agent-support.prompts": {
        ...AGENT_SUPPORT_PROVIDER_CONTRACTS.prompts,
        methods: {
          catalog: method(["pal.agent-support.read"], async () => ({
            declarations: manifest.promptSections,
          })),
          provide: method(
            ["pal.agent-support.read"],
            async (input, context) => {
              const value = z
                .object({
                  id: z.literal("pal.skills.available"),
                  request: z
                    .object({
                      projectId: text.optional(),
                      sessionId: z.string(),
                      runId: z.string(),
                      workspacePath: z.string().optional(),
                      availableToolIds: z.array(z.string()).optional(),
                    })
                    .strict(),
                })
                .strict()
                .parse(input);
              if (
                value.request.projectId !== context.projectId ||
                value.request.sessionId !== context.sessionId
              )
                throw new Error("Skill prompt scope does not match its caller");
              const discovered = await contextDiscovery({
                ...callScope(context),
                signal: context.signal,
              });
              return owner.prompt(discovered, callScope(context));
            },
          ),
        },
      },
    },
  };
};
