import { composerSourceContributions } from "@yomni/plugin-sdk/composer-source";
import { connectorMentions } from "./composer";
import { z } from "zod";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  CONNECTOR_CATALOG_CONTRACT,
  CONNECTOR_OPERATIONS_CONTRACT,
  CONNECTOR_OAUTH_CONTRACT,
  CONNECTOR_CONFIGURATION_READ_CONTRACT,
  MCP_CONFIGURATIONS_CONTRACT,
} from "@yomni/contracts/connectors-entry";
import { createDynamicToolProvider } from "@yomni/plugin-sdk/tool-provider";
import manifest from "../yomni-manifest.json";
import { ConnectorsOwner } from "./owner";
import { mcpSkillSource } from "./mcp-skill-source";
import { mcpEventSource } from "./mcp-event-source";
const id = z.string().trim().min(1).max(200);
const target = z.object({ id }).strict();
const scopeSchema = z
  .object({
    projectId: z.string().nullable(),
    sessionId: z.string().optional(),
  })
  .strict();
const scopeTarget = z
  .object({ id, scope: scopeSchema.default({ projectId: null }) })
  .strict();
const scopeOnly = z
  .object({ scope: scopeSchema.default({ projectId: null }) })
  .strict();
export const activate: PluginModule["activate"] = async (host) => {
  const owner = new ConnectorsOwner(host);
  host.lifetime.defer(() => owner.close());
  await owner.initialize();
  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    call: (input, context) => {
      assertServiceCallPermissions(context, [permission], {
        readOnly:
          permission === "yomni.connectors.read" ||
          permission === "yomni.connectors.configurations.read",
      });
      return call(input, context);
    },
  });
  const dynamic = createDynamicToolProvider(host, {
    scopeKey: (context, scope) =>
      JSON.stringify([
        context?.projectId ?? scope.projectId ?? null,
        context?.sessionId ?? scope.sessionId,
      ]),
    snapshot: async (context, scope) =>
      owner.toolSnapshot({
        projectId: context?.projectId ?? scope.projectId ?? null,
        ...((context?.sessionId ?? scope.sessionId)
          ? { sessionId: context?.sessionId ?? scope.sessionId }
          : {}),
      }),
  });
  return composerSourceContributions(host, {
    composer: [connectorMentions(owner)],
    slotContributions: manifest.declarations.consumes
      .slots as import("@yomni/contracts").PluginSlotContribution[],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      [`${host.pluginId}.catalog`]: {
        ...CONNECTOR_CATALOG_CONTRACT,
        methods: {
          catalog: method("yomni.connectors.read", async (input) => {
            scopeOnly.parse(input);
            return owner.catalog();
          }),
          list: method("yomni.connectors.read", async (input) =>
            owner.list(scopeOnly.parse(input).scope),
          ),
          configuration: method("yomni.connectors.read", async (input) =>
            owner.configuration(target.parse(input).id),
          ),
          parseSource: method("yomni.connectors.read", async (input) =>
            owner.parseSource(
              z
                .object({ source: z.string().max(1000000) })
                .strict()
                .parse(input).source,
            ),
          ),
          servers: method("yomni.connectors.read", async (input) => {
            const value = scopeOnly
              .extend({ managed: z.boolean().optional() })
              .parse(input);
            return owner.servers(value.scope, value.managed);
          }),
          previewPlan: method("yomni.connectors.read", async (input, context) =>
            owner.previewPlan(target.parse(input).id, context),
          ),
        },
        events: {
          changed: {
            requiredPermissions: ["yomni.connectors.read"],
            subscribe: (emit) =>
              owner.onChanged(() => emit(owner.currentRevision())),
          },
        },
      },
      [`${host.pluginId}.operations`]: {
        ...CONNECTOR_OPERATIONS_CONTRACT,
        methods: {
          create: method("yomni.connectors.write", async (input) =>
            owner.create(
              z
                .object({
                  definitionId: id,
                  name: z.string().trim().min(1).max(200),
                  values: z.record(z.string()).optional(),
                })
                .strict()
                .parse(input),
            ),
          ),
          update: method("yomni.connectors.write", async (input, context) =>
            owner.update(
              z
                .object({
                  id,
                  name: z.string().trim().min(1).max(200),
                  values: z.record(z.string().nullable()).optional(),
                })
                .strict()
                .parse(input),
              context,
            ),
          ),
          save: method("yomni.connectors.write", async (input, context) =>
            owner.save(
              input as Parameters<ConnectorsOwner["save"]>[0],
              context,
            ),
          ),
          importConfigs: method(
            "yomni.connectors.write",
            async (input, context) =>
              owner.importConfigs(
                z
                  .object({
                    configurations: z.array(z.unknown()).min(1).max(100),
                  })
                  .strict()
                  .parse(input).configurations,
                context,
              ),
          ),
          resolveSource: method(
            "yomni.connectors.write",
            async (input, context) =>
              owner.resolveSource(
                z
                  .object({ source: z.string().max(1000000) })
                  .strict()
                  .parse(input).source,
                context,
              ),
          ),
          installPlan: method(
            "yomni.connectors.write",
            async (input, context) => {
              const value = target
                .extend({ scope: z.enum(["global", "project"]) })
                .parse(input);
              return owner.installPlan(value.id, value.scope, context);
            },
          ),
          setEnabled: method(
            "yomni.connectors.write",
            async (input, context) => {
              const value = scopeTarget
                .extend({ enabled: z.boolean().nullable() })
                .parse(input);
              return owner.setEnabled(
                value.id,
                value.enabled,
                value.scope,
                context,
              );
            },
          ),
          testConnection: method(
            "yomni.connectors.write",
            async (input, context) => {
              const value = scopeTarget.parse(input);
              return owner.testConnection(value.id, value.scope, context);
            },
          ),
          remove: method("yomni.connectors.write", async (input) =>
            owner.remove(target.parse(input).id),
          ),
        },
      },
      [`${host.pluginId}.oauth`]: {
        ...CONNECTOR_OAUTH_CONTRACT,
        methods: {
          login: method("yomni.connectors.write", async (input, context) => {
            const value = scopeTarget.parse(input);
            return owner.login(value.id, value.scope, context);
          }),
          cancelLogin: method("yomni.connectors.write", async (input) =>
            owner.cancelLogin(target.parse(input).id),
          ),
          logout: method("yomni.connectors.write", async (input) =>
            owner.logout(target.parse(input).id),
          ),
        },
      },
      [`${host.pluginId}.configuration-read`]: {
        ...CONNECTOR_CONFIGURATION_READ_CONTRACT,
        methods: {
          read: method("yomni.connectors.configurations.read", async (input) =>
            owner.readConfiguration(target.parse(input).id),
          ),
        },
      },
      [`${host.pluginId}.configurations`]: {
        ...MCP_CONFIGURATIONS_CONTRACT,
        methods: {
          read: method("yomni.connectors.configurations.read", async (input) =>
            owner.readConfiguration(target.parse(input).id),
          ),
          snapshot: method(
            "yomni.connectors.configurations.read",
            async (input, context) => {
              const value = scopeOnly
                .extend({ lifetime: z.instanceof(AbortSignal).optional() })
                .parse(input);
              return owner.snapshot(value.scope, context, value.lifetime);
            },
          ),
        },
      },
      [`${host.pluginId}.tools`]: dynamic,
      [`${host.pluginId}.skills`]: mcpSkillSource(owner, host.pluginId),
      [`${host.pluginId}.events`]: mcpEventSource(owner),
    },
  });
};
