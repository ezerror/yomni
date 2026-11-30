import { createHash } from "node:crypto";
import { serialize } from "node:v8";
import { BUILTIN_ACCESS_DEFINITIONS } from "@yomni/contracts";
import type {
  PluginContext,
  PluginCatalogApi,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  TOOL_AUTHORIZATIONS_CONTRACT,
  TOOL_AUTHORIZATION_PERMISSION,
  type ToolAuthorizationClaim,
  type ToolAuthorizationGrant,
} from "@yomni/contracts/tool-provider";

const readOnlyPermissions = new WeakMap<
  PluginCatalogApi,
  {
    revision: number;
    permissions: ReadonlyMap<string, boolean>;
  }
>();

export function isReadOnlyToolPermission(
  host: PluginContext,
  permission: string,
): boolean {
  const catalog = host.catalog;
  const revision = catalog?.revision;
  const cached = catalog && readOnlyPermissions.get(catalog);
  if (revision !== undefined && cached?.revision === revision)
    return cached.permissions.get(permission) === true;
  // Access effects are declarations. Grants and activation state remain live
  // checks at the execution boundary, independently of this metadata index.
  const permissions = new Map<string, boolean>();
  for (const entry of [
    ...BUILTIN_ACCESS_DEFINITIONS,
    ...(catalog?.list() ?? []).flatMap(
      (entry) => entry.manifest.declarations?.provides?.access ?? [],
    ),
  ]) {
    if (entry.target.kind !== "permission") continue;
    permissions.set(
      entry.target.id,
      (permissions.get(entry.target.id) ?? true) &&
        entry.effect === "read" &&
        (entry.effects ?? []).every((effect) => effect === "read"),
    );
  }
  if (catalog && revision !== undefined)
    readOnlyPermissions.set(catalog, { revision, permissions });
  return permissions.get(permission) === true;
}

/** Exact cloneable operation fingerprint, independent of object identity and RPC completion. */
export function toolAuthorizationFingerprint(
  value: Omit<ToolAuthorizationClaim, "authorization">,
): string {
  const context = value.context;
  // V8 distinguishes packed and sparse array storage; RPC clones must hash identically.
  return createHash("sha256")
    .update(
      serialize(
        structuredClone([
          value.phase,
          value.tool,
          value.revision,
          value.preparedId,
          value.input,
          context.projectId,
          context.sessionId,
          context.runId,
          context.workspacePath,
          context.toolCallId,
          context.toolVersions,
          context.userMessage,
          ...(value.approvalVersion === undefined ? [] : [value.approvalVersion]),
        ]),
      ),
    )
    .digest("hex");
}

export async function claimToolAuthorization(
  host: PluginContext,
  scope: ServiceCallContext,
  claim: ToolAuthorizationClaim,
): Promise<ToolAuthorizationGrant> {
  const issuer = scope.callerAuthority;
  if (
    !issuer ||
    issuer.pluginId !== scope.caller ||
    issuer.signal.aborted ||
    !issuer.available() ||
    !issuer.grantedPermissions.includes(TOOL_AUTHORIZATION_PERMISSION)
  )
    throw new Error(
      "Tool execution requires an authorized tool approval issuer",
    );
  const offers = Object.entries(issuer.manifest.provides ?? {}).filter(
    ([, offer]) =>
      offer.contract === TOOL_AUTHORIZATIONS_CONTRACT.contract &&
      offer.apiVersion === 1 &&
      offer.transport === "reference",
  );
  if (offers.length !== 1 || !host.selectService)
    throw new Error(
      "Tool approval issuer must publish one declared verification service",
    );
  if (typeof claim.authorization !== "string" || !claim.authorization)
    throw new Error("A one-use tool authorization is required");
  const handle = await host.selectService(
    "toolAuthorizations",
    { provider: issuer.pluginId, service: offers[0]![0] },
    {
      ...(scope.projectId ? { projectId: scope.projectId } : {}),
      ...(scope.sessionId === undefined ? {} : { sessionId: scope.sessionId }),
      signal: host.signal,
    },
  );
  const grant = (await handle.call("claim", claim, {
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    ...(scope.sessionId === undefined ? {} : { sessionId: scope.sessionId }),
    signal: scope.signal,
  })) as ToolAuthorizationGrant;
  scope.signal.throwIfAborted();
  if (
    !issuer.available() ||
    !(grant?.signal instanceof AbortSignal) ||
    !Array.isArray(grant.permissionBudget) ||
    grant.permissionBudget.some(
      (permission) =>
        typeof permission !== "string" ||
        (issuer.permissionBudget &&
          !issuer.permissionBudget.includes(permission)),
    ) ||
    typeof grant.readOnly !== "boolean" ||
    (issuer.readOnly && !grant.readOnly)
  )
    throw new Error("Tool approval authorization is invalid or was withdrawn");
  grant.signal.throwIfAborted();
  return grant;
}
