import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import Ajv from "ajv";
import Ajv2019 from "ajv/dist/2019.js";
import Ajv2020 from "ajv/dist/2020.js";
import { withYomniOperationContext } from "./yomni-binding";
import { createToolHookProviders } from "./tool-hook-provider";
import {
  claimToolAuthorization,
  isReadOnlyToolPermission,
} from "./tool-authorization";
import {
  TOOL_PROVIDER_CONTRACT,
  toolProviderServiceId,
  type ToolProviderContext,
  type ToolProviderExecutionEvent,
  type ToolProviderPreparation,
  type ToolProviderCatalog,
  type ToolAuthorizationGrant,
  type ToolAuthorizationPhase,
} from "@yomni/contracts";
import type {
  PluginContext,
  PluginContributions,
  PluginService,
  PluginServiceMethod,
  ServiceCallContext,
  ServiceCallerAuthority,
  ToolContribution,
  ToolContext,
  ToolDefinition,
} from "@yomni/contracts";

export { TOOL_PROVIDER_CONTRACT, toolProviderServiceId };
export {
  toolAuthorizationFingerprint,
  isReadOnlyToolPermission,
} from "./tool-authorization";
export {
  createToolHookProviders,
  validateToolHookDefinition,
} from "./tool-hook-provider";
export {
  createDynamicToolProvider,
  type DynamicToolProviderOptions,
} from "./dynamic-tool-provider";
export function toolProviderRevision(
  definitions: readonly ToolDefinition[],
): string {
  return createHash("sha256").update(JSON.stringify(definitions)).digest("hex");
}
type Prepared = Awaited<ReturnType<NonNullable<ToolContribution["prepare"]>>>;
interface Preparation {
  readonly id: string;
  readonly tool: ToolContribution;
  readonly prepared: Prepared;
  readonly authority: ServiceCallerAuthority;
  readonly contextKey: string;
  readonly lifetime: AbortSignal;
  readonly controller: AbortController;
  readonly detach: () => void;
  executing: boolean;
  released: boolean;
  disposing?: Promise<void>;
}
const contextKeys = new Set([
  "projectId",
  "workspacePath",
  "sessionId",
  "runId",
  "toolCallId",
  "toolVersions",
  "userMessage",
]);
function object(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error("Tool provider requests must be data objects");
  return value as Record<string, unknown>;
}
function keys(input: Record<string, unknown>, allowed: readonly string[]) {
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    throw new Error("Unknown tool provider request field");
}
function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value)
    throw new Error(`Tool provider ${field} is required`);
  return value;
}
function data<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    throw new Error("Tool provider values must contain cloneable data");
  }
}
function contextData(
  input: unknown,
  context: ServiceCallContext,
): ToolProviderContext {
  const value = object(input);
  if (Object.keys(value).some((key) => !contextKeys.has(key)))
    throw new Error(
      "Tool context must not contain callbacks, signals or authority",
    );
  if (typeof value.sessionId !== "string" || typeof value.runId !== "string")
    throw new Error("Tool run and session context are required");
  for (const field of ["projectId", "workspacePath", "toolCallId"])
    if (value[field] !== undefined && typeof value[field] !== "string")
      throw new Error("Invalid tool context");
  if (
    (value.projectId ?? undefined) !== context.projectId ||
    (value.sessionId || undefined) !== context.sessionId
  )
    throw new Error("Tool provider scope mismatch");
  return data(value) as unknown as ToolProviderContext;
}
const contextKey = (context: ToolProviderContext) =>
  JSON.stringify([
    context.projectId,
    context.sessionId,
    context.runId,
    context.toolCallId,
    context.workspacePath,
  ]);

/** Provider-side adapter only. Approval, role policy and result retention belong to the tools owner. */
export function createToolProviderState(
  host: PluginContext,
  contributions: readonly ToolContribution[],
  options: {
    readonly lifetime?: import("@yomni/contracts").PluginLifetime;
    readonly revision?: string;
  } = {},
): { readonly service: PluginService; settled(): Promise<void> } {
  const providerLifetime = options.lifetime ?? host.lifetime;
  const providerSignal = AbortSignal.any([
    host.signal,
    providerLifetime.signal,
  ]);
  const policies = new WeakMap<ToolContext, ToolAuthorizationGrant>();
  if (!host.withCallPolicy)
    throw new Error("Update the plugin host to support bounded tool calls");
  const invoke = <T>(
    tool: ToolContribution,
    context: ToolContext,
    callback: () => T,
    readOnly = false,
  ): T =>
    host.withCallPolicy!(
      {
        permissionBudget: tool.definition.requiredPermissions.filter(
          (permission) =>
            !policies.get(context) ||
            policies.get(context)!.permissionBudget.includes(permission),
        ),
        readOnly: readOnly || policies.get(context)?.readOnly === true,
      },
      () => withYomniOperationContext(host, context, callback),
    );
  const permitted = (tool: ToolContribution, caller: ServiceCallerAuthority) =>
    tool.definition.requiredPermissions.every(
      (permission) =>
        host.grantedPermissions.has(permission) &&
        (!caller.permissionBudget ||
          caller.permissionBudget.includes(permission)) &&
        (!caller.readOnly || isReadOnlyToolPermission(host, permission)),
    );
  const tools = new Map<string, ToolContribution>();
  const revision =
    options.revision ??
    toolProviderRevision(contributions.map((tool) => tool.definition));
  const requireRevision = (value: unknown) => {
    if (value !== revision)
      throw new Error(
        "Tool catalog changed; read the current catalog and prepare this call again",
      );
  };
  const preparations = new Map<string, Preparation>();
  const pending = new Set<Promise<unknown>>();
  const cleanupErrors: unknown[] = [];
  let closed = false;
  for (const tool of contributions) {
    if (
      !/^[a-zA-Z0-9_]{1,64}$/.test(tool.definition.id) ||
      ["yomni_tool_search", "yomni_tool_call", "tool_result_read"].includes(
        tool.definition.id,
      ) ||
      tools.has(tool.definition.id) ||
      typeof tool.execute !== "function"
    )
      throw new Error("Invalid or duplicate tool definition");
    if (
      !tool.definition.requiredPermissions.every((permission) =>
        host.grantedPermissions.has(permission),
      )
    )
      throw new Error("Tool provider permission is not granted");
    if (
      (tool.definition.workspaceEffects === "input") !==
      (typeof tool.hasWorkspaceEffects === "function")
    )
      throw new Error("Input workspace effects require a declared evaluator");
    if (
      tool.definition.executionKind === "interaction" &&
      tool.definition.requiredPermissions.length
    )
      throw new Error("Interaction tools cannot declare operation permissions");
    tools.set(tool.definition.id, {
      ...tool,
      definition: data(tool.definition),
    });
  }
  const declared = host.catalog
    ?.list()
    .find((entry) => entry.manifest.id === host.pluginId)?.manifest.tools;
  if (
    declared?.length &&
    !isDeepStrictEqual(
      declared,
      contributions.map((tool) => tool.definition),
    )
  )
    throw new Error("Activated tools differ from manifest declarations");
  const ajv = new Ajv({
    strict: false,
    allErrors: false,
    validateFormats: false,
  });
  let ajv2019: Ajv2019 | undefined;
  let ajv2020: Ajv2020 | undefined;
  const schemas = new WeakMap<ToolContribution, ReturnType<Ajv["compile"]>>();
  const validateInput = (tool: ToolContribution, input: unknown) => {
    let validate = schemas.get(tool);
    if (!validate) {
      const dialect = tool.definition.inputSchema.$schema;
      const compiler =
        typeof dialect === "string" &&
        dialect.replace(/#$/, "") ===
          "https://json-schema.org/draft/2020-12/schema"
          ? (ajv2020 ??= new Ajv2020({
              strict: false,
              allErrors: false,
              validateFormats: false,
            }))
          : typeof dialect === "string" &&
              dialect.replace(/#$/, "") ===
                "https://json-schema.org/draft/2019-09/schema"
            ? (ajv2019 ??= new Ajv2019({
                strict: false,
                allErrors: false,
                validateFormats: false,
              }))
            : ajv;
      validate = compiler.compile(tool.definition.inputSchema);
      schemas.set(tool, validate);
    }
    if (!validate(input))
      throw new Error(`INVALID_ARGUMENTS: ${ajv.errorsText(validate.errors)}`);
  };
  const track = <T>(work: Promise<T>): Promise<T> => {
    pending.add(work);
    void work.finally(() => pending.delete(work)).catch(() => {});
    return work;
  };
  const authority = (context: ServiceCallContext): ServiceCallerAuthority => {
    providerSignal.throwIfAborted();
    context.signal.throwIfAborted();
    const caller = context.callerAuthority;
    if (
      closed ||
      !caller ||
      caller.pluginId !== context.caller ||
      caller.signal.aborted ||
      !caller.available()
    )
      throw new Error(
        "Tool provider requires an available calling plugin activation",
      );
    return caller;
  };
  const admitted = (id: unknown, context: ServiceCallContext) => {
    const caller = authority(context);
    const tool = tools.get(text(id, "tool"));
    if (!tool)
      throw new Error("Choose a tool from the current provider catalog");
    if (!permitted(tool, caller))
      throw new Error("Tool permission is not granted to the calling plugin");
    return { caller, tool };
  };
  const authorize = async (
    input: Record<string, unknown>,
    context: ServiceCallContext,
    phase: ToolAuthorizationPhase,
    value: ToolProviderContext,
    operationInput?: unknown,
  ): Promise<ToolAuthorizationGrant> => {
    const id = text(input.tool, "tool");
    const grant = await claimToolAuthorization(host, context, {
      authorization: text(input.authorization, "authorization"),
      phase,
      tool: id,
      revision,
      context: value,
      ...(operationInput === undefined ? {} : { input: operationInput }),
      ...(typeof input.preparedId === "string"
        ? { preparedId: input.preparedId }
        : {}),
      ...(typeof input.approvalVersion === "string"
        ? { approvalVersion: input.approvalVersion }
        : {}),
    });
    if (
      !tools
        .get(id)!
        .definition.requiredPermissions.every((permission) =>
          grant.permissionBudget.includes(permission),
        )
    )
      throw new Error(
        "Tool authorization does not cover its required permissions",
      );
    return grant;
  };
  const toolContext = (
    value: ToolProviderContext,
    context: ServiceCallContext,
    lifetime?: AbortSignal,
    policy?: ToolAuthorizationGrant,
  ): ToolContext => {
    const result: ToolContext = {
      ...value,
      signal: AbortSignal.any([
        providerSignal,
        context.signal,
        context.callerAuthority!.signal,
        ...(lifetime ? [lifetime] : []),
        ...(policy ? [policy.signal] : []),
      ]),
    };
    if (policy) policies.set(result, policy);
    return result;
  };
  const dispose = (entry: Preparation): Promise<void> => {
    entry.released = true;
    entry.detach();
    entry.controller.abort(new Error("Tool preparation released"));
    if (entry.executing) return Promise.resolve();
    preparations.delete(entry.id);
    return (entry.disposing ??= track(
      Promise.resolve()
        .then(() => entry.prepared.dispose?.())
        .then(() => {}),
    ));
  };
  const flush = async () => {
    while (pending.size) await Promise.allSettled([...pending]);
  };
  providerLifetime.finalize(flush);
  providerLifetime.defer(async () => {
    closed = true;
    await Promise.allSettled([...preparations.values()].map(dispose));
    await flush();
    if (cleanupErrors.length)
      throw new AggregateError(
        cleanupErrors,
        "Tool preparations did not close cleanly",
      );
  });
  providerSignal.addEventListener(
    "abort",
    () => {
      for (const entry of preparations.values())
        void dispose(entry).catch((error) => cleanupErrors.push(error));
    },
    { once: true },
  );
  const method = (call: PluginServiceMethod["call"]): PluginServiceMethod => ({
    requiredPermissions: [],
    call: (input, context) =>
      track(Promise.resolve().then(() => call(input, context))),
  });
  const execute = async (
    raw: unknown,
    context: ServiceCallContext,
    progress?: (message: string) => Promise<void>,
  ): Promise<unknown> => {
    const input = object(raw);
    keys(input, ["tool", "context", "preparedId", "revision", "authorization", "approvalVersion"]);
    requireRevision(input.revision);
    const { caller, tool } = admitted(input.tool, context);
    const value = contextData(input.context, context);
    const entry = preparations.get(text(input.preparedId, "preparedId"));
    if (
      !entry ||
      entry.released ||
      entry.executing ||
      entry.tool !== tool ||
      entry.authority.signal !== caller.signal ||
      entry.authority.pluginId !== caller.pluginId ||
      entry.contextKey !== contextKey(value)
    )
      throw new Error(
        "Tool preparation is unavailable; prepare this call again",
      );
    if (entry.prepared.approvalVersion !== input.approvalVersion)
      throw new Error("This tool requires a version-aware approval. Reload the tool manager and approve the current version.");
    entry.prepared.approvalSignal?.throwIfAborted();
    const policy = await authorize(
      input,
      context,
      "execute",
      value,
      entry.prepared.input,
    );
    entry.executing = true;
    try {
      entry.lifetime.throwIfAborted();
      const execution = toolContext(value, context, entry.lifetime, policy);
      if (
        tool.isAvailable &&
        !invoke(tool, execution, () => tool.isAvailable!(execution), true)
      )
        throw new Error("Tool is unavailable in this context");
      const bound = {
        ...execution,
        ...(progress ? { reportProgress: progress } : {}),
      };
      policies.set(bound, policy);
      const result = await invoke(tool, bound, () =>
        tool.execute(entry.prepared.input, bound),
      );
      execution.signal.throwIfAborted();
      authority(context);
      return data(result);
    } finally {
      entry.executing = false;
      await dispose(entry);
    }
  };
  const service: PluginService = {
    ...TOOL_PROVIDER_CONTRACT,
    methods: {
      catalog: method(async (raw, context) => {
        const input = object(raw);
        keys(input, ["context"]);
        authority(context);
        const value =
          input.context === undefined
            ? undefined
            : contextData(input.context, context);
        return {
          revision,
          definitions: [...tools.values()]
            .filter((tool) =>
              tool.definition.requiredPermissions.every((permission) =>
                host.grantedPermissions.has(permission),
              ),
            )
            .filter(
              (tool) =>
                !value ||
                !tool.isAvailable ||
                invoke(
                  tool,
                  toolContext(value, context),
                  () => tool.isAvailable!(toolContext(value, context)),
                  true,
                ),
            )
            .map((tool) =>
              data(
                value && tool.definitionForContext
                  ? invoke(
                      tool,
                      toolContext(value, context),
                      () =>
                        tool.definitionForContext!(toolContext(value, context)),
                      true,
                    )
                  : tool.definition,
              ),
            ),
        } satisfies ToolProviderCatalog;
      }),
      validate: method(async (raw, context) => {
        const input = object(raw);
        keys(input, ["tool", "input", "context", "revision", "authorization"]);
        requireRevision(input.revision);
        const { tool } = admitted(input.tool, context);
        const value = contextData(input.context, context);
        const policy = await authorize(
          input,
          context,
          "validate",
          value,
          input.input,
        );
        const bound = toolContext(value, context, undefined, policy);
        if (Object.hasOwn(input, "input")) validateInput(tool, input.input);
        return {
          definition: data(
            invoke(
              tool,
              bound,
              () => tool.definitionForContext?.(bound) ?? tool.definition,
              true,
            ),
          ),
          available:
            !tool.isAvailable ||
            invoke(tool, bound, () => tool.isAvailable!(bound), true),
          ...(tool.resultFormat ? { resultFormat: tool.resultFormat } : {}),
          ...(tool.hasWorkspaceEffects && Object.hasOwn(input, "input")
            ? {
                workspaceEffects: invoke(
                  tool,
                  bound,
                  () => tool.hasWorkspaceEffects!(input.input, bound),
                  true,
                ),
              }
            : {}),
        };
      }),
      prepare: method(
        async (raw, context): Promise<ToolProviderPreparation> => {
          const input = object(raw);
          keys(input, [
            "tool",
            "input",
            "context",
            "lifetime",
            "revision",
            "authorization",
          ]);
          requireRevision(input.revision);
          const { caller, tool } = admitted(input.tool, context);
          const value = contextData(input.context, context);
          const policy = await authorize(
            input,
            context,
            "prepare",
            value,
            input.input,
          );
          if (!(input.lifetime instanceof AbortSignal))
            throw new Error(
              "An execution lifetime signal is required for tool preparation",
            );
          const controller = new AbortController();
          const lifetime = AbortSignal.any([
            providerSignal,
            caller.signal,
            input.lifetime,
            controller.signal,
            policy.signal,
          ]);
          const bound = toolContext(value, context, lifetime, policy);
          bound.signal.throwIfAborted();
          validateInput(tool, input.input);
          if (
            tool.isAvailable &&
            !invoke(tool, bound, () => tool.isAvailable!(bound), true)
          )
            throw new Error("Tool is unavailable in this context");
          const prepared = tool.prepare
            ? await invoke(
                tool,
                bound,
                () => tool.prepare!(data(input.input), bound),
                true,
              )
            : { input: data(input.input), preview: undefined };
          let accepted = false;
          try {
            bound.signal.throwIfAborted();
            authority(context);
            if (
              prepared.executionTimeoutMs !== undefined &&
              (!Number.isSafeInteger(prepared.executionTimeoutMs) ||
                prepared.executionTimeoutMs < 0)
            )
              throw new Error("INVALID_EXECUTION_BUDGET");
            const result = {
              id: randomUUID(),
              input: data(prepared.input),
              preview: data(prepared.preview),
              ...(prepared.restartSafeApproval === undefined
                ? {}
                : { restartSafeApproval: prepared.restartSafeApproval }),
              ...(prepared.approvalVersion === undefined ? {} :
                { approvalVersion: prepared.approvalVersion }),
              ...(prepared.approvalSignal === undefined ? {} :
                { approvalSignal: prepared.approvalSignal }),
              ...(prepared.executionTimeoutMs === undefined
                ? {}
                : { executionTimeoutMs: prepared.executionTimeoutMs }),
            };
            const revoke = () => {
              void dispose(entry).catch((error) => cleanupErrors.push(error));
            };
            const entry: Preparation = {
              id: result.id,
              tool,
              prepared,
              authority: caller,
              contextKey: contextKey(value),
              lifetime,
              controller,
              executing: false,
              released: false,
              detach: () => lifetime.removeEventListener("abort", revoke),
            };
            lifetime.addEventListener("abort", revoke, { once: true });
            lifetime.throwIfAborted();
            preparations.set(entry.id, entry);
            accepted = true;
            return result;
          } finally {
            if (!accepted) await prepared.dispose?.();
          }
        },
      ),
      execute: {
        ...method((input, context) => execute(input, context)),
        async *stream(
          input,
          context,
        ): AsyncIterable<ToolProviderExecutionEvent> {
          let latest: ToolProviderExecutionEvent | undefined;
          let wake: (() => void) | undefined;
          let done = false;
          let failure: unknown;
          const result = track(
            execute(input, context, async (message) => {
              context.signal.throwIfAborted();
              latest = { type: "progress", message };
              wake?.();
            }),
          );
          void result.then(
            (value) => {
              latest = { type: "result", value };
              done = true;
              wake?.();
            },
            (error) => {
              failure = error;
              done = true;
              wake?.();
            },
          );
          for (;;) {
            if (latest) {
              const event = latest;
              latest = undefined;
              yield event;
              if (event.type === "result") return;
            }
            if (done) {
              if (failure) throw failure;
              return;
            }
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
            wake = undefined;
          }
        },
      },
      releasePrepared: method(async (raw, context) => {
        const input = object(raw);
        keys(input, ["id"]);
        const caller = authority(context);
        const entry = preparations.get(text(input.id, "id"));
        if (!entry) return;
        if (
          entry.authority.signal !== caller.signal ||
          entry.authority.pluginId !== caller.pluginId
        )
          throw new Error(
            "Tool preparation belongs to a different caller activation",
          );
        await dispose(entry);
      }),
      preview: method(async (raw, context) => {
        const input = object(raw);
        keys(input, [
          "tool",
          "delta",
          "reset",
          "context",
          "revision",
          "authorization",
        ]);
        requireRevision(input.revision);
        const { tool } = admitted(input.tool, context);
        const value = contextData(input.context, context);
        const policy = await authorize(input, context, "preview", value, {
          delta: input.delta,
          reset: input.reset === true,
        });
        const bound = toolContext(value, context, undefined, policy);
        if (input.reset === true) {
          invoke(tool, bound, () => tool.clearInputPreview?.(bound), true);
          return;
        }
        if (typeof input.delta !== "string")
          throw new Error("Tool preview delta must be text");
        return data(
          await invoke(
            tool,
            bound,
            () => tool.observeInputDelta?.(input.delta as string, bound),
            true,
          ),
        );
      }),
      resultAvailable: method(async (raw, context) => {
        const input = object(raw);
        keys(input, ["tool", "input", "context", "revision", "authorization"]);
        requireRevision(input.revision);
        const { tool } = admitted(input.tool, context);
        const value = contextData(input.context, context);
        const policy = await authorize(
          input,
          context,
          "resultAvailable",
          value,
          input.input,
        );
        const bound = toolContext(value, context, undefined, policy);
        return (
          (!tool.isAvailable ||
            invoke(tool, bound, () => tool.isAvailable!(bound), true)) &&
          (!tool.isResultAvailable ||
            invoke(
              tool,
              bound,
              () => tool.isResultAvailable!(input.input, bound),
              true,
            ))
        );
      }),
    },
  };
  return { service, settled: flush };
}

export function createToolProvider(
  host: PluginContext,
  contributions: readonly ToolContribution[],
): PluginService {
  return createToolProviderState(host, contributions).service;
}

/** Explicit conversion used at the product cutover; never publishes raw tool callbacks. */
export function toolProviderContributions(
  host: PluginContext,
  value: PluginContributions,
): PluginContributions {
  const { tools, toolHooks, ...rest } = value;
  const hooks =
    toolHooks !== undefined ? createToolHookProviders(host, toolHooks) : {};
  if (Object.keys(hooks).some((id) => Object.hasOwn(rest.services ?? {}, id)))
    throw new Error("Tool hook provider service is already declared");
  const services = { ...rest.services, ...hooks };
  const declared = host.catalog
    ?.list()
    .find((entry) => entry.manifest.id === host.pluginId)?.manifest.tools;
  if (
    declared?.length &&
    !tools?.length &&
    !Object.values(services).some(
      (service) => service.contract === TOOL_PROVIDER_CONTRACT.contract,
    )
  )
    throw new Error("Activated tools differ from manifest declarations");
  if (!tools?.length)
    return { ...rest, ...(Object.keys(services).length ? { services } : {}) };
  const id = toolProviderServiceId(host.pluginId);
  if (Object.hasOwn(rest.services ?? {}, id))
    throw new Error("Tool provider service is already declared");
  const order = new Map(
    declared?.map((definition, index) => [definition.id, index]),
  );
  const ordered = declared?.length
    ? [...tools].sort(
        (left, right) =>
          (order.get(left.definition.id) ?? Infinity) -
          (order.get(right.definition.id) ?? Infinity),
      )
    : tools;
  return {
    ...rest,
    services: { ...services, [id]: createToolProvider(host, ordered) },
  };
}
