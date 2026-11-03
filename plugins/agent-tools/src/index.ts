import declaration from "../pal-manifest.json";
import type {
  PluginModule,
  PluginServiceMethod,
  ServiceCallContext,
} from "@anypal/contracts/plugin";
import type { PluginPermissionDefinition } from "@anypal/contracts";
import {
  AGENT_TOOL_PRESENTATION_SLOTS,
  AGENT_TOOLS_CATALOG_CONTRACT,
  AGENT_TOOLS_EXECUTION_CONTRACT,
  AGENT_TOOLS_MANAGEMENT_CONTRACT,
  AGENT_TOOLS_APPROVALS_CONTRACT,
  type AgentToolsExecutionEvent,
} from "@anypal/contracts/agent-tools";
import { AgentToolsOwner } from "./owner";
import { TOOL_AUTHORIZATIONS_CONTRACT } from "@anypal/contracts/tool-provider";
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
  return {
    slotContributions: declaration.declarations.consumes.slots as import("@anypal/contracts").PluginSlotContribution[],
    kinds: declaration.declarations.provides.kinds as import("@anypal/contracts").PluginKindDefinition[],
    slots: AGENT_TOOL_PRESENTATION_SLOTS,
    permissions: declaration.declarations.provides
      .permissions as readonly PluginPermissionDefinition[],
    services: {
      "pal.agent-tools.authorizations": {
        ...TOOL_AUTHORIZATIONS_CONTRACT,
        methods: {
          claim: {
            requiredPermissions: [],
            call: async (input, context) =>
              owner.authorizations.claim(input, context),
          },
        },
      },
      "pal.agent-tools.catalog": {
        ...AGENT_TOOLS_CATALOG_CONTRACT,
        methods: {
          settings: method("pal.agent-tools.read", (input, context) =>
            owner.settings(input, context),
          ),
          approvals: method("pal.agent-tools.read", () =>
            owner.approvals.snapshot(),
          ),
          view: method("pal.agent-tools.read", (input, context) =>
            owner.view(input, context),
          ),
          presentation: method("pal.agent-tools.read", (input, context) =>
            owner.presentation(input, context),
          ),
        },
        events: {
          changed: {
            requiredPermissions: ["pal.agent-tools.read"],
            subscribe: (emit) => owner.subscribe(emit),
          },
        },
      },
      "pal.agent-tools.approvals": {
        ...AGENT_TOOLS_APPROVALS_CONTRACT,
        methods: {
          request: method(
            "pal.agent-tools.execute",
            (input, context) => owner.requestApproval(input, context),
            125000,
          ),
          mode: method("pal.agent-tools.execute", () => owner.preferences.mode),
        },
      },
      "pal.agent-tools.management": {
        ...AGENT_TOOLS_MANAGEMENT_CONTRACT,
        methods: {
          setLoadingMode: method("pal.agent-tools.manage", (input, context) =>
            owner.setLoading(input, context),
          ),
          setOwnerEnabled: method("pal.agent-tools.manage", (input, context) =>
            owner.setOwner(input, context),
          ),
          setToolsEnabled: method("pal.agent-tools.manage", (input) =>
            owner.setToolsEnabled(input),
          ),
          setApprovalMode: method("pal.agent-tools.manage", (input) =>
            owner.approvals.mode(
              (input as { mode: Parameters<typeof owner.approvals.mode>[0] })
                .mode,
            ),
          ),
          resolveApproval: method("pal.agent-tools.manage", (input) => {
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
          revokeApproval: method("pal.agent-tools.manage", (input) =>
            owner.approvals.revoke((input as { id: string }).id),
          ),
        },
      },
      "pal.agent-tools.execution": {
        ...AGENT_TOOLS_EXECUTION_CONTRACT,
        methods: {
          open: method("pal.agent-tools.execute", (input, context) =>
            owner.open(input, context),
          ),
          preview: method("pal.agent-tools.execute", (input, context) =>
            owner.preview(input, context),
          ),
          close: method("pal.agent-tools.execute", (input, context) =>
            owner.closeExecution((input as { id: string }).id, context),
          ),
          execute: {
            ...method(
              "pal.agent-tools.execute",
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
  };
};
