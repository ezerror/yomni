import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import { z } from "zod";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
  ServiceCallContext,
  ServiceCallScope,
} from "@yomni/contracts/plugin";
import type {
  ToolContext,
  ToolContribution,
  ToolDefinition,
  SessionId,
  Project,
} from "@yomni/contracts";
import {
  SKILL_CATALOG_CONTRACT,
  SKILL_INSTRUCTIONS_CONTRACT,
  SKILL_MANAGEMENT_CONTRACT,
  SKILL_EXECUTE_TOOL,
  SKILL_RESOURCE_TOOL,
} from "@yomni/contracts/skills";
import { AGENT_SUPPORT_PROVIDER_CONTRACTS } from "@yomni/contracts/agent-support";
import { createToolProvider } from "@yomni/plugin-sdk/tool-provider";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import manifest from "../yomni-manifest.json";
import { SkillsOwner } from "./owner";
import { SkillInstaller } from "./installer";
import { skillMarket } from "./market";

const text = z.string().min(1).max(500);
const discovery = z
  .object({ workspaceResource: z.string().uuid().optional(), sshWorkspaceOnly: z.boolean().optional() })
  .strict();
const discoveryData = (input: unknown) => {
  const value = discovery.parse(input);
  return {
    ...(value.workspaceResource ? { workspaceResource: value.workspaceResource } : {}),
    ...(value.sshWorkspaceOnly ? { sshWorkspaceOnly: true } : {}),
  };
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
                permission === "yomni.storage.write" ||
                permission === "yomni.fs.write",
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
  async function activeWorkspace(context: {
    projectId?: string;
    sessionId?: string;
    signal: AbortSignal;
  }) {
    const services = host.services;
    const scope = callScope(context);
    let authoritative: string | undefined;
    try {
      if (context.sessionId && services?.workflowQuery) {
        const conversation = await conversationWorkflowClient(
          { query: services.workflowQuery }, scope,
        ).get(context.sessionId as SessionId);
        if (conversation && conversation.projectId !== context.projectId) return undefined;
        authoritative = conversation?.workspaceBinding?.resourceId;
      }
      if (!authoritative && context.projectId && services?.projects) {
        const project = await services.projects.call("get", { id: context.projectId }, scope) as Project | undefined;
        if (project?.id === context.projectId && project.source === "ssh") authoritative = project.resourceId;
      }
    } catch {
      context.signal.throwIfAborted();
      return undefined;
    }
    return authoritative;
  }
  async function contextDiscovery(context: Parameters<typeof activeWorkspace>[0], requested: ReturnType<typeof discoveryData> = {}) {
    const currentWorkspace = () => activeWorkspace(context);
    const authoritative = await currentWorkspace();
    return authoritative && (!requested.workspaceResource || requested.workspaceResource === authoritative)
      ? { ...requested, workspaceResource: authoritative, activeWorkspace: currentWorkspace }
      : requested;
  }
  const tools: ToolContribution[] = (
    manifest.tools as readonly ToolDefinition[]
  ).map((definition) => ({
    definition,
    ...(definition.id === SKILL_EXECUTE_TOOL
      ? {
          resultFormat: "text" as const,
          prepare: async (raw: unknown, context: ToolContext) => {
            const input = raw as { skill?: string; source?: string; uri?: string };
            const scope = callScope(context);
            const { skill, ...lifetime } = await owner.prepareLoad(input, await contextDiscovery(context), scope);
            return {
              input: { skill: skill.id, approvedVersion: skill.contentVersion },
              preview: skill.remoteSource ? {
                kind: "content-version",
                name: skill.name, description: skill.description,
                source: skill.remoteSource.name, uri: skill.remoteSource.uri,
              } : undefined,
              ...(skill.contentVersion ? { approvalVersion: skill.contentVersion } : {}),
              ...lifetime,
            };
          },
        }
      : {}),
    execute: async (raw, context: ToolContext) => {
      const input = raw as { skill: string; path?: string; offset?: number; approvedVersion?: string },
        discovered = await contextDiscovery(context),
        scope = callScope(context);
      return definition.id === SKILL_EXECUTE_TOOL
        ? owner.execute(input.skill, discovered, scope, {
            runId: context.runId,
          }, input.approvedVersion)
        : owner.runResource(
            input.skill,
            input.path!,
            input.offset ?? 0,
            discovered,
            scope,
            context.runId,
          );
    },
  }));
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      "yomni.skills.catalog": {
        ...SKILL_CATALOG_CONTRACT,
        methods: {
          market: method(
            ["yomni.skills.read"],
            async (input, context) => {
              const { query, page, source } = z
                .object({
                  query: z.string().trim().max(200).default(""),
                  page: z.number().int().nonnegative().optional(),
                  source: z
                    .enum(["skills.sh", "skillhub"])
                    .default("skills.sh"),
                })
                .strict()
                .parse(input);
              if (query || page !== undefined)
                assertServiceCallPermissions(context, ["yomni.network.fetch"], {
                  readOnly: true,
                });
              return skillMarket(query, context.signal, page, source);
            },
            20000,
          ),
          list: method(["yomni.skills.read"], async (input, context) =>
            owner.list(await contextDiscovery(context, discoveryData(input)), callScope(context)),
          ),
          previewInstructions: method(["yomni.skills.read"], async (input, context) => {
            const { id, revision } = z.object({
              id: z.string().min(1).max(500), revision: z.string().regex(/^[a-f0-9]{64}$/),
            }).strict().parse(input);
            return owner.read(id, revision, await contextDiscovery(context), callScope(context));
          }),
          refresh: method(
            ["yomni.skills.read"],
            async (input, context) => {
              const { marketMetadata, ...options } = discovery
                .extend({ marketMetadata: z.boolean().optional() })
                .parse(input);
              const discovered = await contextDiscovery(context, discoveryData(options));
              if (marketMetadata) {
                assertServiceCallPermissions(context, [
                  "yomni.network.fetch",
                  "yomni.skills.manage",
                  "yomni.storage.write",
                ]);
                await owner.restoreMarketArtwork(
                  discovered,
                  callScope(context),
                );
              }
              return owner.list(discovered, callScope(context));
            },
            20000,
          ),
        },
      },
      "yomni.skills.instructions": {
        ...SKILL_INSTRUCTIONS_CONTRACT,
        methods: {
          read: method(["yomni.storage.read"], async (input, context) => {
            const value = target.parse(input);
            return owner.read(
              value.id,
              value.revision,
              await contextDiscovery(context, discoveryData({ workspaceResource: value.workspaceResource, sshWorkspaceOnly: value.sshWorkspaceOnly })),
              callScope(context),
              value.execution,
            );
          }),
          resources: method(["yomni.storage.read"], async (input, context) => {
            const value = target.parse(input);
            return owner.resources(
              value.id,
              value.revision,
              await contextDiscovery(context, discoveryData({ workspaceResource: value.workspaceResource, sshWorkspaceOnly: value.sshWorkspaceOnly })),
              callScope(context),
              value.execution,
            );
          }),
          resource: method(["yomni.storage.read"], async (input, context) => {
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
              await contextDiscovery(context, discoveryData({ workspaceResource: value.workspaceResource, sshWorkspaceOnly: value.sshWorkspaceOnly })),
              callScope(context),
              value.execution,
            );
          }),
        },
      },
      "yomni.skills.management": {
        ...SKILL_MANAGEMENT_CONTRACT,
        methods: {
          setEnabled: method(
            ["yomni.skills.manage", "yomni.storage.write"],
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
          roots: method(["yomni.skills.manage"], async (input, context) => {
            z.object({}).strict().parse(input);
            if (context.projectId || context.sessionId)
              throw new Error(
                "Open global skill settings to manage additional roots",
              );
            return owner.preferences.snapshot().roots;
          }),
          addRoot: method(
            ["yomni.skills.manage", "yomni.fs.read", "yomni.storage.write"],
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
            ["yomni.skills.manage", "yomni.storage.write"],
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
            ["yomni.skills.manage", "yomni.fs.read", "yomni.fs.write"],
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
                requirePermission(context, "yomni.network.fetch");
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
          preview: method(["yomni.skills.manage"], async (input, context) => {
            const { id, includeContents } = z
              .object({ id: text, includeContents: z.boolean().optional() })
              .strict()
              .parse(input);
            return installer.preview(
              id,
              context.caller,
              context.ownerSignal!,
              includeContents,
            );
          }),
          install: method(
            [
              "yomni.skills.manage",
              "yomni.fs.read",
              "yomni.fs.write",
              "yomni.storage.write",
            ],
            async (input, context) => {
              const value = discovery
                .extend({
                  id: text,
                  activation: z.enum(["enable", "disabled"]).optional(),
                  iconUrl: z
                    .string()
                    .url()
                    .max(8000)
                    .regex(/^https?:\/\//i)
                    .optional(),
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
                  ...(value.iconUrl ? { iconUrl: value.iconUrl } : {}),
                },
                context.caller,
                context.ownerSignal!,
                callScope(context),
              );
            },
            120000,
          ),
          forget: method(
            ["yomni.skills.manage", "yomni.storage.write"],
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
      "yomni.skills.tools": createToolProvider(host, tools),
      "yomni.skills.agent-support.prompts": {
        ...AGENT_SUPPORT_PROVIDER_CONTRACTS.prompts,
        methods: {
          catalog: method(["yomni.agent-support.read"], async () => ({
            declarations: manifest.promptSections,
          })),
          provide: method(
            ["yomni.agent-support.read"],
            async (input, context) => {
              const value = z
                .object({
                  id: z.literal("yomni.skills.available"),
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
