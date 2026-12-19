import declaration from "../yomni-manifest.json";
import type {
  PluginModule,
  PluginServiceMethod,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type { PluginPermissionDefinition, PluginSlotDefinition } from "@yomni/contracts";
import {
  AGENT_TOOLS_CATALOG_CONTRACT,
  AGENT_TOOLS_EXECUTION_CONTRACT,
  AGENT_TOOLS_MANAGEMENT_CONTRACT,
  AGENT_TOOLS_APPROVALS_CONTRACT,
  type AgentToolsExecutionEvent,
} from "@yomni/contracts/agent-tools";
import { AgentToolsOwner } from "./owner";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { TOOL_AUTHORIZATIONS_CONTRACT } from "@yomni/contracts/tool-provider";
import { NOTIFICATION_REQUESTS } from "@yomni/contracts/notifications-entry";
export const activate: PluginModule["activate"] = async (host) => {
  const owner = new AgentToolsOwner(host, host.storagePath);
  host.lifetime.defer(() => owner.close());
  host.lifetime.finalize(() => owner.flush());
  await owner.initialize();
  const method = (
    permission: string,
    call: (input: unknown, context: ServiceCallContext) => unknown,
    timeoutMs?: number,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    call: async (input, context) => call(input, context),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return agentSupportContributions(host, {
    sessionDeleted: (event) => owner.deleteSessionResults(event.sessionId),
    slotContributions: declaration.declarations.consumes
      .slots as import("@yomni/contracts").PluginSlotContribution[],
    kinds: declaration.declarations.provides
      .kinds as import("@yomni/contracts").PluginKindDefinition[],
    slots: declaration.declarations.provides.slots as PluginSlotDefinition[],
    permissions: declaration.declarations.provides
      .permissions as readonly PluginPermissionDefinition[],
    services: {
      "yomni.agent-tools.notification-requests": {
        ...NOTIFICATION_REQUESTS,
        methods: {
          list: method("yomni.notifications.read", async () =>
            owner.approvals.requests(),
          ),
          respond: method("yomni.notifications.manage", (input, context) =>
            owner.approvals.respondRequest(input, context),
          ),
        },
        events: {
          changed: {
            requiredPermissions: ["yomni.notifications.read"],
            subscribe: (emit) => owner.approvals.subscribeRequests(() => emit({})),
          },
        },
      },
      "yomni.agent-tools.authorizations": {
        ...TOOL_AUTHORIZATIONS_CONTRACT,
        methods: {
          claim: {
            requiredPermissions: [],
            call: async (input, context) =>
              owner.authorizations.claim(input, context),
          },
        },
      },
      "yomni.agent-tools.catalog": {
        ...AGENT_TOOLS_CATALOG_CONTRACT,
        methods: {
          settings: method("yomni.agent-tools.read", (input, context) =>
            owner.settings(input, context),
          ),
          approvals: method("yomni.agent-tools.read", (input, context) => {
            const runId = (input as {runId?: unknown} | undefined)?.runId;
            if (runId === undefined) {
              const id = (input as {projectId?: unknown} | undefined)?.projectId;
              if (id === undefined) return owner.approvals.snapshot();
              if (typeof id !== "string" || !id.trim()) throw new Error("Choose a project");
              const access = owner.preferences.access(id);
              return {mode:owner.preferences.effectiveMode(id), ...(access ? {projectAccess: access} : {}),pending:[],remembered:[]};
            }
            if (typeof runId !== "string" || !runId || !context.sessionId)
              throw new Error("Choose a conversation and run before reading its approvals.");
            return owner.approvals.snapshot({
              ...(context.projectId ? { projectId: context.projectId } : {}),
              sessionId: context.sessionId, runId,
            });
          }),
          view: method("yomni.agent-tools.read", (input, context) =>
            owner.view(input, context),
          ),
          presentation: method("yomni.agent-tools.read", (input, context) =>
            owner.presentation(input, context),
          ),
        },
        events: {
          changed: {
            requiredPermissions: ["yomni.agent-tools.read"],
            subscribe: (emit) => owner.subscribe(emit),
          },
        },
      },
      "yomni.agent-tools.approvals": {
        ...AGENT_TOOLS_APPROVALS_CONTRACT,
        methods: {
          request: method(
            "yomni.agent-tools.execute",
            (input, context) => owner.requestApproval(input, context),
            125000,
          ),
          mode: method(
            "yomni.agent-tools.execute",
            async (input, context) => {
              const value = input as { runId?: unknown; profileId?: unknown } | undefined;
              const mode = typeof value?.runId === "string" &&
                typeof value.profileId === "string" && value.profileId
                ? await owner.runApprovalMode(context, value.runId, value.profileId)
                : undefined;
              return mode ?? owner.preferences.effectiveMode(context.projectId);
            },
          ),
        },
      },
      "yomni.agent-tools.management": {
        ...AGENT_TOOLS_MANAGEMENT_CONTRACT,
        methods: {
          setLoadingMode: method("yomni.agent-tools.manage", (input, context) =>
            owner.setLoading(input, context),
          ),
          setOwnerEnabled: method(
            "yomni.agent-tools.manage",
            (input, context) => owner.setOwner(input, context),
          ),
          setToolsEnabled: method("yomni.agent-tools.manage", (input) =>
            owner.setToolsEnabled(input),
          ),
          setApprovalMode: method("yomni.agent-tools.manage", (input) => {
            const value = input as {projectId?: string; access?: import("@yomni/contracts/agent-tools").ProjectAccess | null; mode?: import("@yomni/contracts").ApprovalMode};
            if (value.projectId !== undefined && value.access !== undefined)
              return owner.approvals.project(value.projectId, value.access);
            if (!value.mode || value.projectId !== undefined || value.access !== undefined) throw new Error("Choose a permission level");
            return owner.approvals.mode(value.mode);
          }),
          resolveApproval: method("yomni.agent-tools.manage", (input) => {
            const value = input as {
              id: string;
              allow: boolean;
              remember?: boolean;
            };
            if (
              typeof value.id !== "string" ||
              typeof value.allow !== "boolean" ||
              (value.remember !== undefined &&
                typeof value.remember !== "boolean")
            )
              throw new Error("Choose a pending tool approval decision");
            return owner.approvals.resolve(
              value.id,
              value.allow,
              value.remember === true,
            );
          }),
          revokeApproval: method("yomni.agent-tools.manage", (input) =>
            owner.approvals.revoke((input as { id: string }).id),
          ),
        },
      },
      "yomni.agent-tools.execution": {
        ...AGENT_TOOLS_EXECUTION_CONTRACT,
        methods: {
          open: method("yomni.agent-tools.execute", (input, context) =>
            owner.open(input, context),
          ),
          preview: method("yomni.agent-tools.execute", (input, context) =>
            owner.preview(input, context),
          ),
          close: method("yomni.agent-tools.execute", (input, context) =>
            owner.closeExecution((input as { id: string }).id, context),
          ),
          execute: {
            ...method(
              "yomni.agent-tools.execute",
              (input, context) => owner.execute(input, context),
              0,
            ),
            stream: async function* (input, context) {
              let pending: AgentToolsExecutionEvent | undefined;
              let wake: (() => void) | undefined;
              let done = false;
              let failure: unknown;
              const operation = owner
                .execute(input, context, async (message) => {
                  pending = { type: "progress", message };
                  wake?.();
                })
                .then(
                  (value) => {
                    pending = { type: "result", value };
                  },
                  (error) => {
                    failure = error;
                  },
                )
                .finally(() => {
                  done = true;
                  wake?.();
                });
              try {
                while (!done || pending) {
                  if (pending) {
                    const value = pending;
                    pending = undefined;
                    yield value;
                  } else
                    await new Promise<void>((resolve) => {
                      wake = resolve;
                    });
                }
                if (failure !== undefined) throw failure;
              } finally {
                await operation;
              }
            },
          },
        },
      },
    },
  });
};
