import { createHash } from "node:crypto";
import type {
  PluginContext,
  PluginService,
  ServiceCallContext,
  ToolContext,
  ToolHookContribution,
} from "@yomni/contracts";
import {
  TOOL_GUARDS_CONTRACT,
  TOOL_RESULTS_CONTRACT,
  type ToolHookDefinition,
  type ToolHookInvocation,
} from "@yomni/contracts/tool-provider";
import { withYomniOperationContext } from "./yomni-binding";

export function validateToolHookDefinition(value: ToolHookDefinition): void {
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).some(
      (key) => !["id", "order", "toolNames"].includes(key),
    ) ||
    !/^[a-zA-Z0-9._-]{1,100}$/.test(value.id) ||
    (value.order !== undefined && !Number.isSafeInteger(value.order)) ||
    (value.toolNames !== undefined &&
      (!Array.isArray(value.toolNames) ||
        !value.toolNames.length ||
        value.toolNames.some(
          (name) =>
            typeof name !== "string" || !/^[a-zA-Z0-9_]{1,64}$/.test(name),
        )))
  )
    throw new Error("Invalid tool hook definition");
}

/** Local callbacks remain inside their providing service and its activation. */
export function createToolHookProviders(
  host: PluginContext,
  contributions: readonly ToolHookContribution[],
): Readonly<Record<string, PluginService>> {
  if (!host.withCallPolicy)
    throw new Error("Update the host to support bounded tool policies");
  const ids = new Set<string>();
  for (const hook of contributions) {
    const { guard, result, ...definition } = hook;
    validateToolHookDefinition(definition);
    if (
      ids.has(hook.id) ||
      ![guard, result].some(Boolean) ||
      [guard, result].some(
        (value) => value !== undefined && typeof value !== "function",
      )
    )
      throw new Error("Invalid or duplicate tool hook callback");
    ids.add(hook.id);
  }
  const offers =
    host.catalog?.list().find((entry) => entry.manifest.id === host.pluginId)
      ?.manifest.provides ?? {};
  const services: Record<string, PluginService> = {};
  for (const [kind, contract, permission] of [
    ["guard", TOOL_GUARDS_CONTRACT, "yomni.tools.intercept"],
    ["result", TOOL_RESULTS_CONTRACT, "yomni.runs.observe"],
  ] as const) {
    const hooks = new Map(
      contributions.filter((hook) => hook[kind]).map((hook) => [hook.id, hook]),
    );
    if (
      !hooks.size &&
      !Object.values(offers).some(
        (offer) => offer.contract === contract.contract,
      )
    )
      continue;
    if (!host.grantedPermissions.has(permission))
      throw new Error(`Tool ${kind} callbacks require ${permission}`);
    const definitions = [...hooks.values()].map(
      ({ id, order, toolNames }): ToolHookDefinition => ({
        id,
        ...(order === undefined ? {} : { order }),
        ...(toolNames ? { toolNames: [...toolNames] } : {}),
      }),
    );
    const revision = createHash("sha256")
      .update(JSON.stringify(definitions))
      .digest("hex");
    const admit = (scope: ServiceCallContext) => {
      host.signal.throwIfAborted();
      scope.signal.throwIfAborted();
      const caller = scope.callerAuthority;
      if (
        !host.grantedPermissions.has(permission) ||
        !caller ||
        caller.pluginId !== scope.caller ||
        caller.signal.aborted ||
        !caller.available() ||
        !caller.grantedPermissions.includes(permission)
      )
        throw new Error(
          "Tool hook requires an authorized calling plugin activation",
        );
      return caller;
    };
    services[
      `${host.pluginId}.tool-${kind === "guard" ? "guards" : "results"}`
    ] = {
      ...contract,
      methods: {
        catalog: {
          requiredPermissions: [permission],
          call: async (_input, scope) => {
            admit(scope);
            return { revision, hooks: structuredClone(definitions) };
          },
        },
        invoke: {
          requiredPermissions: [permission],
          call: async (input, scope) => {
            const caller = admit(scope);
            const value = input as ToolHookInvocation;
            if (
              !value ||
              typeof value !== "object" ||
              Object.keys(value).some(
                (key) =>
                  ![
                    "revision",
                    "id",
                    "call",
                    "context",
                    "lifetime",
                    "content",
                  ].includes(key),
              ) ||
              value.revision !== revision ||
              !(value.lifetime instanceof AbortSignal)
            )
              throw new Error(
                "Tool hook catalog changed or invocation is invalid",
              );
            const hook = hooks.get(value.id);
            if (!hook) throw new Error("Tool hook is unavailable");
            const data = value.context;
            if (
              !data ||
              typeof data !== "object" ||
              Object.keys(data).some(
                (key) =>
                  ![
                    "projectId",
                    "sessionId",
                    "runId",
                    "workspacePath",
                    "toolCallId",
                    "toolVersions",
                    "userMessage",
                  ].includes(key),
              ) ||
              data.projectId !== scope.projectId ||
              data.sessionId !== (scope.sessionId ?? "") ||
              typeof data.runId !== "string" ||
              (kind === "result" && typeof value.content !== "string")
            )
              throw new Error("Tool hook scope does not match its caller");
            const call = structuredClone(value.call);
            if (
              !call ||
              typeof call.id !== "string" ||
              typeof call.name !== "string" ||
              (hook.toolNames && !hook.toolNames.includes(call.name))
            )
              throw new Error("Tool hook target is invalid");
            const context: ToolContext = {
              ...structuredClone(data),
              signal: AbortSignal.any([
                host.signal,
                caller.signal,
                scope.signal,
                value.lifetime,
                ...(scope.authorizationSignal
                  ? [scope.authorizationSignal]
                  : []),
              ]),
            };
            context.signal.throwIfAborted();
            const request = { call, context };
            const decision = await host.withCallPolicy!(
              {
                ...(caller.permissionBudget
                  ? { permissionBudget: caller.permissionBudget }
                  : {}),
                ...(caller.readOnly ? { readOnly: true } : {}),
              },
              () =>
                withYomniOperationContext(host, context, () =>
                  kind === "guard"
                    ? hook.guard!(request)
                    : hook.result!({ ...request, content: value.content! }),
                ),
            );
            context.signal.throwIfAborted();
            if (
              kind === "guard" &&
              decision !== undefined &&
              typeof decision !== "boolean" &&
              typeof decision !== "string"
            )
              throw new Error("INVALID_TOOL_GUARD_DECISION");
            return kind === "guard" ? decision : undefined;
          },
        },
      },
    };
  }
  return services;
}
