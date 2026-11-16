import declaration from "../yomni-manifest.json";
import type {
  PluginModule,
  PluginServiceMethod,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type { PluginPermissionDefinition } from "@yomni/contracts";
import {
  AGENT_SUPPORT_CONTEXT_CONTRACT,
  AGENT_SUPPORT_PROMPTS_CONTRACT,
  AGENT_SUPPORT_HOOKS_CONTRACT,
  AGENT_SUPPORT_LIFECYCLE_CONTRACT,
  AGENT_SUPPORT_CHANGES_CONTRACT,
  AGENT_SUPPORT_CLEANUP_CATALOG_CONTRACT,
  AGENT_SUPPORT_CLEANUPS_CONTRACT,
  AGENT_SUPPORT_OBSERVATIONS_CONTRACT,
  AGENT_SUPPORT_WORKSPACE_CONTRACT,
  AGENT_SUPPORT_PERMISSIONS as permissions,
} from "@yomni/contracts/agent-support";
import { AgentSupportOwner } from "./owner";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";

export const activate: PluginModule["activate"] = async (host) => {
  const owner = new AgentSupportOwner(host);
  await owner.initialize();
  const method = (
    permission: string,
    call: (input: unknown, context: ServiceCallContext) => unknown,
    timeoutMs = 0,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    timeoutMs,
    call: async (input, context) => {
      if (context.finalization) context.finalization.assertActive();
      else
        assertServiceCallPermissions(context, [permission], {
          readOnly: permission === permissions.read,
        });
      return call(input, context);
    },
  });
  return {
    permissions: declaration.declarations.provides
      .permissions as readonly PluginPermissionDefinition[],
    services: {
      "yomni.agent-support.context": {
        ...AGENT_SUPPORT_CONTEXT_CONTRACT,
        methods: {
          collect: method(
            permissions.read,
            (input, context) => owner.collect(input, context),
            0,
          ),
        },
      },
      "yomni.agent-support.prompts": {
        ...AGENT_SUPPORT_PROMPTS_CONTRACT,
        methods: {
          inspect: method(
            permissions.read,
            (_input, context) => owner.inspectPromptDocuments(context),
            0,
          ),
          collect: method(
            permissions.read,
            (input, context) => owner.promptSections(input, context),
            0,
          ),
          transformPromptDocument: method(
            permissions.read,
            (input, context) => owner.transform(input, context),
            0,
          ),
        },
      },
      "yomni.agent-support.hooks": {
        ...AGENT_SUPPORT_HOOKS_CONTRACT,
        methods: {
          beforePrompt: method(
            permissions.intercept,
            (input, context) => owner.beforePrompt(input, context),
            0,
          ),
        },
      },
      "yomni.agent-support.lifecycle": {
        ...AGENT_SUPPORT_LIFECYCLE_CONTRACT,
        methods: {
          sessionCreated: method(
            permissions.observe,
            (input, context) =>
              owner.lifecycle("sessionCreated", input, context),
            0,
          ),
          runFinished: method(
            permissions.observe,
            (input, context) => owner.lifecycle("runFinished", input, context),
            0,
          ),
        },
      },
      "yomni.agent-support.changes": {
        ...AGENT_SUPPORT_CHANGES_CONTRACT,
        methods: {
          begin: method(
            permissions.manage,
            (input, context) => owner.begin(input, context),
            0,
          ),
          finish: method(
            permissions.manage,
            (input, context) => owner.finish(input, context),
            0,
          ),
          dispose: method(
            permissions.manage,
            (input, context) => owner.dispose(input, context),
            0,
          ),
        },
      },
      "yomni.agent-support.cleanup-catalog": {
        ...AGENT_SUPPORT_CLEANUP_CATALOG_CONTRACT,
        methods: {
          owners: method(permissions.read, (_input, context) =>
            owner.cleanupOwners(context),
          ),
          pendingOwners: method(permissions.read, () => owner.pendingOwners()),
        },
      },
      "yomni.agent-support.cleanups": {
        ...AGENT_SUPPORT_CLEANUPS_CONTRACT,
        methods: {
          pending: method(permissions.manage, (input, context) =>
            owner.setPending(input, context),
          ),
          deliver: method(
            permissions.manage,
            (input, context) => owner.deliverCleanup(input, context),
            0,
          ),
        },
      },
      "yomni.agent-support.observations": {
        ...AGENT_SUPPORT_OBSERVATIONS_CONTRACT,
        methods: {
          owners: method(
            permissions.observe,
            (_input, context) => owner.observationOwners(context),
            0,
          ),
          deliver: method(
            permissions.observe,
            (input, context) => owner.observe(input, context),
            0,
          ),
          schedule: method(
            permissions.observe,
            (input, context) => owner.schedule(input, context),
            0,
          ),
        },
      },
      "yomni.agent-support.workspace-preparation": {
        ...AGENT_SUPPORT_WORKSPACE_CONTRACT,
        methods: {
          plan: method(
            permissions.manage,
            (input, context) => owner.plan(input, context),
            0,
          ),
          prepare: {
            ...method(
              permissions.manage,
              async (input, context) => {
                for await (const event of owner.prepare(input, context))
                  if (event.type === "result") return event;
              },
              0,
            ),
            stream: (input, context) => owner.prepare(input, context),
          },
        },
      },
    },
  };
};
