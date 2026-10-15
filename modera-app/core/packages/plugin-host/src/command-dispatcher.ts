import type {
  PluginCommandContribution,
  PluginPermission,
  PluginUiRequest,
  ToolContext,
} from "@modera/contracts";
import type { ValidateFunction } from "ajv";
import { cancellable } from "./lifecycle";

/** Validated, activation-owned entry; lookup is supplied by the registry. */
export interface CommandEntry {
  readonly owner: string;
  readonly host?: boolean;
  readonly command: PluginCommandContribution;
  readonly signal: AbortSignal;
  readonly validate: ValidateFunction | undefined;
}

export interface CommandCall {
  readonly task?: import("@modera/contracts").TaskContext | undefined;
  readonly awaitSettlement?: boolean | undefined;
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
  "permissionBudget" | "readOnly" | "callers" | "originRequest"
> & { readonly request?: PluginUiRequest };
/** One execution policy for surface roots and same/cross-plugin composition. */
export class CommandDispatcher {
  private readonly policies = new WeakMap<ToolContext, CommandAuthority>();
  authority(context: ToolContext): CommandAuthority | undefined {
    return this.policies.get(context);
  }
  constructor(
    private readonly lookup: (id: string) => CommandEntry | undefined,
    private readonly available: (owner: string, projectId: string) => boolean,
    private readonly grantedPermissions?: (
      owner: string,
    ) => readonly PluginPermission[],
    private readonly scopeSignal?: (
      owner: string,
      projectId: string,
    ) => AbortSignal,
    private readonly mayCall: (owner: string, id: string) => boolean = () =>
      true,
  ) {}

  admit(call: CommandCall): CommandEntry {
    const { caller, id, input, context, request, allowed, depth } = call;
    const entry = this.lookup(id);
    const projectId = context.projectId ?? "";
    if (
      !allowed.includes(id) ||
      !this.mayCall(caller, id) ||
      !entry?.command.run ||
      entry.signal.aborted ||
      !this.available(caller, projectId) ||
      (!entry.host && !this.available(entry.owner, projectId)) ||
      (entry.owner !== caller && entry.command.visibility !== "public")
    ) {
      throw new Error("Command unavailable");
    }
    if (depth >= 16) throw new Error("Command nesting limit exceeded");
    const permissions = entry.command.requiredPermissions ?? [];
    // Legacy callers keep the old resource scope; aliases do not create grants.
    const has = (
      granted: readonly PluginPermission[],
      permission: PluginPermission,
    ) =>
      granted.includes(permission) ||
      (permission === "fs.read" && granted.includes("workspace.read")) ||
      (permission === "fs.write" && granted.includes("workspace.write"));
    const budget = call.permissionBudget ?? permissions;
    if (!permissions.every((permission) => has(budget, permission))) {
      throw new Error("Nested command exceeds caller permissions");
    }
    if (
      this.grantedPermissions &&
      !permissions.every(
        (permission) =>
          has(this.grantedPermissions!(caller), permission) &&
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
    if (!entry.validate?.(selected)) throw new Error("Invalid command input");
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
      ...(this.scopeSignal
        ? [
            this.scopeSignal(caller, projectId),
            ...(entry.host ? [] : [this.scopeSignal(entry.owner, projectId)]),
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
    const operation = Promise.resolve(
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
              callers: [...(call.callers ?? []), caller],
              originRequest: structuredClone(call.originRequest ?? request),
            }
          : {}),
        request: structuredClone(targetRequest),
        commands: {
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
    );
    const result = await (call.awaitSettlement
      ? operation
      : cancellable(operation, signal));
    signal.throwIfAborted();
    if (
      this.lookup(id) !== entry ||
      !this.available(caller, projectId) ||
      (!entry.host && !this.available(entry.owner, projectId))
    )
      throw new Error("Command disabled");
    return structuredClone(result ?? null);
  }
}
