import type {
  PluginCommandContribution,
  PluginPermission,
  PluginUiRequest,
  ToolContext,
} from "@yomni/contracts";
import type { ValidateFunction } from "ajv";
import { isInteractionPresenterCommand } from "@yomni/contracts";
import { cancellable } from "./lifecycle";
import { AsyncLocalStorage } from "node:async_hooks";

/** Validated, activation-owned entry; lookup is supplied by the registry. */
export interface CommandEntry {
  readonly owner: string;
  readonly host?: boolean;
  readonly command: PluginCommandContribution;
  readonly signal: AbortSignal;
  readonly validate: ValidateFunction | undefined;
  readonly usable?: (context: ToolContext) => boolean;
}

export interface ProviderCall {
  readonly id: string;
  readonly version: number;
  readonly provider: string;
}
export interface CommandCall {
  readonly provider?: ProviderCall;
  readonly task?: import("@yomni/contracts").TaskContext | undefined;
  readonly awaitSettlement?: boolean | undefined;
  readonly hostCaller?: boolean;
  readonly acceptResult?: (result: unknown) => void;
  readonly caller: string;
  readonly id: string;
  readonly input: unknown;
  readonly context: ToolContext;
  readonly request: PluginUiRequest;
  readonly allowed: readonly string[];
  readonly depth: number;
  readonly permissionBudget?: readonly PluginPermission[] | undefined;
  readonly readOnly?: boolean;
  readonly callers?: readonly string[];
  readonly originRequest?: PluginUiRequest;
}

export type CommandAuthority = Pick<
  CommandCall,
  "permissionBudget" | "readOnly" | "callers" | "originRequest" | "acceptResult"
> & { readonly request?: PluginUiRequest };
/** A new task owns result admission; it only inherits the initiating operation's restrictions. */
export function backgroundCommandAuthority(
  authority?: CommandAuthority,
): CommandAuthority | undefined {
  if (!authority) return undefined;
  const { acceptResult: _accept, ...inherited } = authority;
  return {
    ...inherited,
    ...(inherited.permissionBudget
      ? { permissionBudget: [...inherited.permissionBudget] }
      : {}),
    ...(inherited.callers ? { callers: [...inherited.callers] } : {}),
  };
}
/** One execution policy for surface roots and same/cross-plugin composition. */
export class CommandDispatcher {
  private readonly invocations = new AsyncLocalStorage<ToolContext>();
  currentContext(): ToolContext | undefined {
    return this.invocations.getStore();
  }
  withoutInvocation<T>(operation: () => T): T {
    return this.invocations.exit(operation);
  }
  /** Host task handoff replaces the short request signal, retaining its policy. */
  withBackgroundContext<T>(
    context: ToolContext,
    operation: () => T,
    parent: ToolContext | null = this.currentContext() ?? null,
  ): T {
    const bound = Object.freeze({ ...(parent ?? {}), ...context });
    const authority = backgroundCommandAuthority(
      parent ? this.policies.get(parent) : undefined,
    );
    if (authority) this.policies.set(bound, authority);
    return this.invocations.run(bound, operation);
  }
  private readonly policies = new WeakMap<ToolContext, CommandAuthority>();
  authority(context: ToolContext): CommandAuthority | undefined {
    return this.policies.get(context);
  }
  /** Retarget a host operation while preserving the original caller and its restrictions. */
  withRetargetedContext<T>(
    source: ToolContext,
    target: ToolContext,
    operation: () => T,
  ): T {
    const authority = this.authority(source);
    if (authority) this.policies.set(target, authority);
    return this.invocations.run(target, operation);
  }
  constructor(
    private readonly lookup: (id: string) => CommandEntry | undefined,
    private readonly available: (owner: string, projectId: string) => boolean,
    private readonly grantedPermissions?: (
      owner: string,
    ) => readonly PluginPermission[],
    private readonly resourceSignal?: (
      owner: string,
      context: import("@yomni/contracts").ToolContext,
    ) => AbortSignal,
    private readonly mayCall: (owner: string, id: string) => boolean = () =>
      true,
    private readonly mayCallProvider: (
      owner: string,
      command: string,
      provider: ProviderCall,
      context: ToolContext,
    ) => boolean = () => false,
    private readonly approvedDelegation: (call: CommandCall) => boolean = () =>
      false,
    private readonly retainExecution: (
      owner: string,
      work: Promise<unknown>,
    ) => void = () => {},
  ) {}

  admit(call: CommandCall, validateInput = true): CommandEntry {
    const { caller, id, input, context, request, allowed, depth } = call;
    const entry = this.lookup(id);
    const projectId = context.projectId ?? "";
    const providerAuthorized =
      !!call.provider &&
      this.mayCallProvider(caller, id, call.provider, context);
    const unavailable = (reason: string) => {
      // Availability probes are expected to fail; log only rejected execution.
      if (validateInput)
        console.warn("[plugins:command-unavailable]", {
          plugin: caller,
          command: id,
          targetOwner: entry?.owner,
          reason,
          ui: request.id,
          projectId: context.projectId,
          sessionId: context.sessionId,
          runId: context.runId,
        });
      return new Error("Command unavailable");
    };
    if (!allowed.includes(id)) throw unavailable("command-not-admitted");
    if (
      !call.hostCaller &&
      !(entry?.host && isInteractionPresenterCommand(id)) &&
      !this.mayCall(caller, id) &&
      !providerAuthorized
    )
      throw unavailable("caller-command-not-declared");
    if (call.provider && !providerAuthorized)
      throw unavailable("provider-not-authorized");
    if (!entry?.command.run) throw unavailable("command-not-registered");
    if (entry.signal.aborted) throw unavailable("command-deactivated");
    if (!call.hostCaller && !this.available(caller, projectId))
      throw unavailable("caller-unavailable");
    if (!entry.host && !this.available(entry.owner, projectId))
      throw unavailable("target-owner-unavailable");
    if (
      call.hostCaller &&
      (!entry.host || entry.owner !== caller) &&
      !providerAuthorized
    )
      throw unavailable("host-caller-not-authorized");
    if (entry.usable && !entry.usable(context))
      throw unavailable("command-unusable-in-context");
    if (entry.owner !== caller && entry.command.visibility !== "public")
      throw unavailable("command-not-public");
    const delegated = this.approvedDelegation(call);
    const permissions = entry.command.requiredPermissions ?? [];
    const has = (
      granted: readonly PluginPermission[],
      permission: PluginPermission,
    ) => granted.includes(permission);
    const budget = call.permissionBudget ?? permissions;
    if (!permissions.every((permission) => has(budget, permission))) {
      throw new Error("Nested command exceeds caller permissions");
    }
    if (
      this.grantedPermissions &&
      !permissions.every(
        (permission) =>
          (call.hostCaller ||
            delegated ||
            has(this.grantedPermissions!(caller), permission)) &&
          (entry.host ||
            has(this.grantedPermissions!(entry.owner), permission)),
      )
    ) {
      throw new Error("Command permission unavailable");
    }
    if (call.readOnly && !entry.command.readOnly) {
      throw new Error("Read-only command cannot call a write command");
    }
    const selected = structuredClone(input);
    if (validateInput && !entry.validate?.(selected))
      throw new Error("Invalid command input");
    return entry;
  }
  async execute(call: CommandCall): Promise<unknown> {
    const { caller, id, input, context, request, depth } = call;
    const entry = this.admit(call);
    const projectId = context.projectId ?? "";
    const budget =
      call.permissionBudget ?? entry.command.requiredPermissions ?? [];
    const signal = AbortSignal.any([
      context.signal,
      entry.signal,
      ...(this.resourceSignal
        ? [
            ...(call.hostCaller ? [] : [this.resourceSignal(caller, context)]),
            ...(entry.host ? [] : [this.resourceSignal(entry.owner, context)]),
          ]
        : []),
    ]);
    // A UI resource belongs to its owner. Cross-plugin business commands use
    // the bound workspace and explicit input, never another plugin's UI target.
    const { resource: _resource, ...sourceRequest } = request;
    const targetRequest = entry.owner === caller ? request : sourceRequest;
    signal.throwIfAborted();
    const selected = structuredClone(input);
    const frozen = Object.freeze({ ...context, signal });
    this.policies.set(frozen, {
      permissionBudget: budget,
      readOnly: Boolean(call.readOnly || entry.command.readOnly),
      callers: [...(call.callers ?? []), caller],
      originRequest: call.originRequest ?? request,
      request: targetRequest,
    });
    const settlements: ((accepted: boolean) => void)[] = [];
    let settled: boolean | undefined;
    const onResult = (listener: (accepted: boolean) => void) => {
      if (settled !== undefined) listener(settled);
      else settlements.push(listener);
    };
    const operation = (() => {
      try {
        return Promise.resolve(
          this.invocations.run(frozen, () =>
            entry.command.run!(selected, {
              context: frozen,
              ...(call.task
                ? {
                    task: {
                      signal,
                      update: (progress) => {
                        signal.throwIfAborted();
                        call.task!.update(progress);
                      },
                    },
                  }
                : {}),
              ...(entry.host
                ? {
                    onResult,
                    callerPolicy: {
                      ...(call.permissionBudget
                        ? { permissionBudget: call.permissionBudget }
                        : {}),
                      ...(call.readOnly === undefined
                        ? {}
                        : { readOnly: call.readOnly }),
                      ...(call.callers ? { callers: call.callers } : {}),
                      ...(call.originRequest
                        ? { originRequest: call.originRequest }
                        : {}),
                      request: call.request,
                    },
                    callers: [...(call.callers ?? []), caller],
                    originRequest: structuredClone(
                      call.originRequest ?? request,
                    ),
                  }
                : {}),
              request: structuredClone(targetRequest),
              command: {
                execute: (nextId, nextInput) =>
                  this.execute({
                    caller: entry.owner,
                    task: call.task,
                    awaitSettlement: call.awaitSettlement,
                    callers: [...(call.callers ?? []), caller],
                    originRequest:
                      entry.owner !== caller && !entry.host
                        ? sourceRequest
                        : (call.originRequest ?? request),
                    id: nextId,
                    input: nextInput,
                    context: frozen,
                    request: targetRequest,
                    allowed: [nextId],
                    depth: depth + 1,
                    permissionBudget: budget,
                    readOnly: Boolean(call.readOnly || entry.command.readOnly),
                  }),
              },
            }),
          ),
        );
      } catch (error) {
        return Promise.reject(error);
      }
    })();
    for (const owner of new Set([
      ...(call.hostCaller ? [] : [caller]),
      ...(entry.host ? [] : [entry.owner]),
    ]))
      this.retainExecution(owner, operation);
    try {
      const result = await (call.awaitSettlement
        ? operation
        : cancellable(operation, signal));
      signal.throwIfAborted();
      if (
        this.lookup(id) !== entry ||
        (call.provider &&
          !this.mayCallProvider(caller, id, call.provider, context)) ||
        (!call.hostCaller && !this.available(caller, projectId)) ||
        (!entry.host && !this.available(entry.owner, projectId))
      )
        throw new Error("Command disabled");
      if (call.provider) this.admit(call, false);
      const cloned = structuredClone(result ?? null);
      call.acceptResult?.(cloned);
      signal.throwIfAborted();
      settled = true;
      return cloned;
    } finally {
      settled ??= false;
      for (const listener of settlements) listener(settled);
    }
  }
}
