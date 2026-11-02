import { isDeepStrictEqual } from "node:util";
import type {
  PluginContext,
  PluginLifetime,
  PluginService,
  PluginServiceMethod,
  ServiceCallContext,
} from "@anypal/contracts/plugin";
import type { ToolContribution } from "@anypal/contracts";
import type { ToolProviderContext } from "@anypal/contracts/tool-provider";
import { TOOL_PROVIDER_CONTRACT } from "@anypal/contracts/tool-provider";
import { createToolProviderState } from "./tool-provider";

export interface DynamicToolProviderOptions {
  /** Read an already available catalog. Discovery must not start external connections or execute tools. */
  snapshot(
    context: ToolProviderContext | undefined,
    scope: ServiceCallContext,
  ):
    | { readonly revision: string; readonly tools: readonly ToolContribution[] }
    | Promise<{
        readonly revision: string;
        readonly tools: readonly ToolContribution[];
      }>;
  scopeKey?(
    context: ToolProviderContext | undefined,
    scope: ServiceCallContext,
  ): string;
}
interface Version {
  readonly revision: string;
  readonly definitions: readonly import("@anypal/contracts").ToolDefinition[];
  readonly lifetime: PluginLifetime;
  readonly state: ReturnType<typeof createToolProviderState>;
}
interface Partition {
  queue: Promise<unknown>;
  current?: Version;
}

/** Revision changes revoke preparations and executions inside one actual provider scope. */
export function createDynamicToolProvider(
  host: PluginContext,
  options: DynamicToolProviderOptions,
): PluginService {
  const scopes = new Map<string, Partition>();
  const retirements = new Set<Promise<void>>();
  const settlements = new Set<Promise<void>>();
  let closed = false;
  const cleanupErrors: unknown[] = [];
  const check = (context: ServiceCallContext) => {
    host.signal.throwIfAborted();
    context.signal.throwIfAborted();
    if (closed) throw new Error("Tool provider is closed");
  };
  const retire = (version: Version) => {
    version.lifetime.quiesce(new Error("Tool provider catalog changed"));
    const settled = version.state.settled();
    settlements.add(settled);
    void settled.finally(() => settlements.delete(settled)).catch(() => {});
    const done = settled.then(() => version.lifetime.dispose());
    retirements.add(done);
    void done.catch((error) => cleanupErrors.push(error));
    void done.finally(() => retirements.delete(done)).catch(() => {});
    return done;
  };
  const settle = async () => {
    closed = true;
    for (const partition of scopes.values())
      if (partition.current) {
        void retire(partition.current);
        delete partition.current;
      }
    await Promise.allSettled(
      [...scopes.values()].map((partition) => partition.queue),
    );
    while (settlements.size) await Promise.allSettled([...settlements]);
    if (cleanupErrors.length)
      throw new AggregateError(
        cleanupErrors,
        "Dynamic tool providers did not close cleanly",
      );
  };
  host.lifetime.finalize(settle);
  host.lifetime.defer(async () => {
    await settle();
    while (retirements.size) await Promise.allSettled([...retirements]);
    if (cleanupErrors.length)
      throw new AggregateError(
        cleanupErrors,
        "Dynamic tool providers did not close cleanly",
      );
  });
  const contextData = (
    raw: unknown,
    context: ServiceCallContext,
  ): ToolProviderContext | undefined => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error("Tool provider request must be a data object");
    const value = (raw as { context?: ToolProviderContext }).context;
    if (value === undefined) return;
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    )
      throw new Error("Invalid tool context");
    if (
      (value.projectId ?? undefined) !== context.projectId ||
      (value.sessionId || undefined) !== context.sessionId
    )
      throw new Error("Tool provider scope mismatch");
    const allowed = new Set([
      "projectId",
      "workspacePath",
      "sessionId",
      "runId",
      "toolCallId",
      "toolVersions",
      "userMessage",
    ]);
    if (Object.keys(value).some((key) => !allowed.has(key)))
      throw new Error("Tool context must contain only data");
    return structuredClone(value);
  };
  const resolve = async (
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<Version> => {
    check(context);
    const value = contextData(raw, context);
    const key =
      options.scopeKey?.(value, context) ??
      JSON.stringify([
        context.projectId,
        context.sessionId,
        value?.workspacePath,
      ]);
    if (typeof key !== "string")
      throw new Error("Invalid tool provider scope key");
    let partition = scopes.get(key);
    if (!partition) {
      partition = { queue: Promise.resolve() };
      scopes.set(key, partition);
    }
    const current = partition;
    const result = current.queue
      .catch(() => {})
      .then(async () => {
        check(context);
        const snapshot = await options.snapshot(value, context);
        check(context);
        if (
          typeof snapshot.revision !== "string" ||
          !snapshot.revision ||
          !Array.isArray(snapshot.tools)
        )
          throw new Error("Invalid tool provider catalog snapshot");
        if (current.current?.revision === snapshot.revision) {
          if (
            !isDeepStrictEqual(
              current.current.definitions,
              snapshot.tools.map((tool) => tool.definition),
            )
          )
            throw new Error(
              "Tool definitions changed without a new catalog revision",
            );
          return current.current;
        }
        const lifetime = host.lifetime.fork();
        let state: ReturnType<typeof createToolProviderState>;
        try {
          state = createToolProviderState(host, snapshot.tools, {
            lifetime,
            revision: snapshot.revision,
          });
        } catch (error) {
          await lifetime.dispose();
          throw error;
        }
        const version = {
          revision: snapshot.revision,
          definitions: structuredClone(
            snapshot.tools.map((tool) => tool.definition),
          ),
          lifetime,
          state,
        };
        const previous = current.current;
        current.current = version;
        if (previous) void retire(previous);
        return version;
      });
    current.queue = result.catch(() => {});
    return result;
  };
  const methods: Record<string, PluginServiceMethod> = {};
  for (const name of [
    "catalog",
    "validate",
    "prepare",
    "execute",
    "preview",
    "resultAvailable",
  ]) {
    methods[name] = {
      requiredPermissions: [],
      call: async (raw, context) => {
        const version = await resolve(raw, context);
        check(context);
        return version.state.service.methods[name]!.call(raw, context);
      },
      ...(name === "execute"
        ? {
            async *stream(raw: unknown, context: ServiceCallContext) {
              const version = await resolve(raw, context);
              check(context);
              const method = version.state.service.methods.execute!;
              if (!method.stream)
                throw new Error("Tool execution streaming is unavailable");
              yield* method.stream(raw, context);
            },
          }
        : {}),
    };
  }
  methods.releasePrepared = {
    requiredPermissions: [],
    call: async (raw, context) => {
      check(context);
      if (
        !raw ||
        typeof raw !== "object" ||
        typeof (raw as { id?: unknown }).id !== "string" ||
        Object.keys(raw).some((key) => key !== "id")
      )
        throw new Error("Tool preparation ID is required");
      await Promise.all(
        [...scopes.values()].flatMap((partition) =>
          partition.current
            ? [
                partition.current.state.service.methods.releasePrepared!.call(
                  raw,
                  context,
                ),
              ]
            : [],
        ),
      );
    },
  };
  return { ...TOOL_PROVIDER_CONTRACT, methods };
}
