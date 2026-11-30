import { randomUUID } from "node:crypto";
import type {
  PluginContext,
  ServiceCallContext,
  ToolDefinition,
  ToolContext,
} from "@yomni/contracts";
import {
  TOOL_AUTHORIZATION_PERMISSION,
  type ToolAuthorizationClaim,
  type ToolAuthorizationGrant,
} from "@yomni/contracts/tool-provider";
import { toolAuthorizationFingerprint } from "@yomni/plugin-sdk/tool-provider";

interface Record {
  readonly owner: string;
  readonly generation: number;
  readonly fingerprint: string;
  readonly definition: ToolDefinition;
  readonly signal: AbortSignal;
  readonly available: () => boolean;
  readonly readOnly: boolean;
  readonly detach: () => void;
}
/** Point authorizations belong to this tools activation, never to the kernel's grant set. */
export class ToolAuthorizations {
  private readonly records = new Map<string, Record>();
  constructor(
    private readonly host: PluginContext,
    private readonly policy: (
      definition: ToolDefinition,
      context: ToolAuthorizationClaim["context"],
    ) => { signal: AbortSignal; readOnly: boolean },
  ) {
    host.signal.addEventListener("abort", () => this.clear(), { once: true });
  }
  issue(
    request: Omit<ToolAuthorizationClaim, "authorization">,
    options: {
      owner: string;
      generation: number;
      definition: ToolDefinition;
      signal: AbortSignal;
      available(): boolean;
    },
  ): string {
    this.host.signal.throwIfAborted();
    options.signal.throwIfAborted();
    if (
      !this.host.grantedPermissions.has(TOOL_AUTHORIZATION_PERMISSION) ||
      !options.available()
    )
      throw new Error("Tool authorization issuer is unavailable");
    const id = randomUUID();
    const policy = this.policy(options.definition, request.context);
    const signal = AbortSignal.any([
      this.host.signal,
      options.signal,
      policy.signal,
    ]);
    const revoke = () => this.discard(id);
    const record: Record = {
      ...options,
      definition: structuredClone(options.definition),
      readOnly: policy.readOnly,
      signal,
      fingerprint: toolAuthorizationFingerprint(request),
      detach: () => signal.removeEventListener("abort", revoke),
    };
    this.records.set(id, record);
    signal.addEventListener("abort", revoke, { once: true });
    return id;
  }
  claim(raw: unknown, context: ServiceCallContext): ToolAuthorizationGrant {
    context.signal.throwIfAborted();
    const value = raw as ToolAuthorizationClaim;
    if (
      !value ||
      typeof value !== "object" ||
      Object.keys(value).some(
        (key) =>
          ![
            "authorization",
            "phase",
            "tool",
            "revision",
            "context",
            "input",
            "preparedId",
            "approvalVersion",
          ].includes(key),
      )
    )
      throw new Error("Invalid tool authorization claim");
    const record = this.records.get(value.authorization);
    const caller = context.callerAuthority;
    const provider = record
      ? this.host
          .catalog!.list(record.owner)
          .find((row) => row.manifest.id === record.owner)
      : undefined;
    if (
      !record ||
      !caller ||
      caller.pluginId !== context.caller ||
      caller.pluginId !== record.owner ||
      !caller.available() ||
      caller.signal.aborted ||
      !context.authorizationSignal ||
      !provider?.available ||
      provider.generation !== record.generation ||
      record.signal.aborted ||
      !record.available() ||
      value.context?.projectId !== context.projectId ||
      value.context?.sessionId !== (context.sessionId ?? "") ||
      !record.definition.requiredPermissions.every((permission) =>
        caller.grantedPermissions.includes(permission),
      ) ||
      toolAuthorizationFingerprint(value) !== record.fingerprint
    )
      throw new Error(
        "Tool authorization is unavailable, mismatched or already used",
      );
    this.discard(value.authorization);
    const signal = AbortSignal.any([
      record.signal,
      context.authorizationSignal,
    ]);
    signal.throwIfAborted();
    return {
      signal,
      permissionBudget: Object.freeze([
        ...record.definition.requiredPermissions,
      ]),
      readOnly: record.readOnly,
    };
  }
  discard(id: string) {
    const record = this.records.get(id);
    if (record) {
      this.records.delete(id);
      record.detach();
    }
  }
  clear() {
    for (const id of this.records.keys()) this.discard(id);
  }
}
