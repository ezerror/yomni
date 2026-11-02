import { randomUUID } from "node:crypto";
import type {
  PluginContext,
  PluginContributions,
  PluginManifest,
  PluginModule,
  ServiceCallContext,
  ServiceCallerAuthority,
  ToolContext,
} from "@anypal/contracts";
import type {
  ToolAuthorizationClaim,
  ToolProviderCatalog,
  ToolProviderPreparation,
} from "@anypal/contracts/tool-provider";
import { TOOL_AUTHORIZATION_PERMISSION } from "@anypal/contracts/tool-provider";
import { toolAuthorizationFingerprint } from "@anypal/plugin-sdk/tool-provider";
import { ResourceLifetime } from "../../packages/plugin-host/src/resource-lifetime";
import { parsePluginManifest } from "@anypal/plugin-host";
export { readPluginManifest } from "../../packages/plugin-host/src/testing";

/**
 * Source-function test assembly. The issuer is a protocol double, so this is
 * not evidence of runtime authorization, approval, or registry integration.
 * Those boundaries are covered by the real agent-tools owner suites.
 */
export async function toolProviderFixture(
  activate: PluginModule<any>["activate"],
  host: Partial<PluginContext>,
  manifest: Pick<PluginManifest, "id" | "permissions">,
) {
  const declaration = parsePluginManifest(manifest);
  const lifetime = host.lifetime ?? new ResourceLifetime(host.signal);
  const authoritySignal = new AbortController().signal;
  const records = new Map<string, string>();
  const prepared = new Map<string, unknown>();
  const authority: ServiceCallerAuthority = {
    pluginId: "test.tool-issuer",
    manifest: {
      id: "test.tool-issuer",
      name: "Tool protocol test issuer",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      permissions: [TOOL_AUTHORIZATION_PERMISSION],
      provides: {
        "test.tool-issuer.verification": {
          contract: "pal.tools.authorizations",
          apiVersion: 1,
          transport: "reference",
        },
      },
    },
    grantedPermissions: [TOOL_AUTHORIZATION_PERMISSION],
    signal: authoritySignal,
    available: () => true,
  };
  const select = host.selectService;
  Object.assign(host, {
    pluginId: host.pluginId ?? manifest.id,
    lifetime,
    signal: host.signal ?? lifetime.signal,
    grantedPermissions: new Set(declaration.permissions),
    withCallPolicy:
      host.withCallPolicy ??
      ((_policy: unknown, operation: () => unknown) => operation()),
    catalog: host.catalog ?? {
      list: () => [
        {
          manifest: declaration,
          generation: 1,
          enabled: true,
          available: true,
          demandable: false,
          state: "active",
          grantedPermissions: declaration.permissions,
        },
      ],
      changes: async function* () {},
    },
    selectService: async (alias: string, binding: unknown, scope: unknown) => {
      if (alias !== "toolAuthorizations") {
        if (!select) throw new Error(`No test service configured for ${alias}`);
        return select(alias, binding as never, scope as never);
      }
      return {
        apiVersion: 1,
        call: async (_method: string, input: unknown) => {
          const claim = input as ToolAuthorizationClaim;
          if (
            records.get(claim.authorization) !==
            toolAuthorizationFingerprint(claim)
          )
            throw new Error("Tool test authorization mismatch");
          records.delete(claim.authorization);
          return {
            signal: authoritySignal,
            permissionBudget: declaration.permissions,
            readOnly: false,
          };
        },
        stream() {
          throw new Error("No verification stream");
        },
        subscribe() {
          throw new Error("No verification event");
        },
      };
    },
  });
  const contributions = (await activate(
    host as PluginContext,
  )) as PluginContributions;
  const services = Object.values(contributions.services ?? {}).filter(
    (service) => service.contract === "pal.tools.provider",
  );
  if (services.length !== 1)
    throw new Error("Expected exactly one explicit tool provider service");
  const service = services[0]!;
  Object.assign(authority, {
    grantedPermissions: [
      ...new Set([
        TOOL_AUTHORIZATION_PERMISSION,
        ...declaration.permissions,
        ...Object.values(contributions.services ?? {}).flatMap((offered) =>
          Object.values(offered.methods).flatMap(
            (method) => method.requiredPermissions,
          ),
        ),
      ]),
    ],
  });
  const scope = (context: ToolContext): ServiceCallContext => ({
    caller: authority.pluginId,
    callerAuthority: authority,
    ownerSignal: authoritySignal,
    authorizationSignal: authoritySignal,
    signal: context.signal,
    depth: 1,
    ...(context.projectId ? { projectId: context.projectId } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  });
  const data = ({
    signal: _signal,
    reportProgress: _progress,
    ...value
  }: ToolContext) => value;
  const catalog = async (context: ToolContext): Promise<ToolProviderCatalog> =>
    service.methods.catalog!.call(
      { context: data(context) },
      scope(context),
    ) as Promise<ToolProviderCatalog>;
  const payload = async (
    phase: ToolAuthorizationClaim["phase"],
    id: string,
    input: unknown,
    context: ToolContext,
    preparedId?: string,
  ) => {
    const revision = (await catalog(context)).revision;
    const claim = {
      authorization: randomUUID(),
      phase,
      tool: id,
      revision,
      context: data(context),
      ...(input === undefined ? {} : { input }),
      ...(preparedId ? { preparedId } : {}),
    };
    records.set(claim.authorization, toolAuthorizationFingerprint(claim));
    return claim;
  };
  const prepare = async (
    id: string,
    input: unknown,
    context: ToolContext,
  ): Promise<ToolProviderPreparation> => {
    const { phase: _phase, ...request } = await payload(
      "prepare",
      id,
      input,
      context,
    );
    const result = (await service.methods.prepare!.call(
      { ...request, lifetime: context.signal },
      scope(context),
    )) as ToolProviderPreparation;
    prepared.set(result.id, result.input);
    return result;
  };
  const release = async (id: string, context: ToolContext) => {
    await service.methods.releasePrepared!.call({ id }, scope(context));
    prepared.delete(id);
  };
  const execute = async (
    id: string,
    preparation: ToolProviderPreparation,
    context: ToolContext,
  ): Promise<unknown> => {
    const {
      phase: _phase,
      input: _input,
      ...request
    } = await payload(
      "execute",
      id,
      prepared.get(preparation.id),
      context,
      preparation.id,
    );
    try {
      return await service.methods.execute!.call(request, scope(context));
    } finally {
      prepared.delete(preparation.id);
    }
  };
  return {
    contributions,
    host: host as PluginContext,
    catalog,
    prepare,
    execute,
    release,
    async serviceCall(
      contract: string,
      method: string,
      input: unknown,
      context: ToolContext,
    ) {
      const offered = Object.values(contributions.services ?? {}).filter(
        (value) => value.contract === contract,
      );
      if (offered.length !== 1)
        throw new Error(`Expected one ${contract} source service`);
      return offered[0]!.methods[method]!.call(input, scope(context));
    },
    async validate(id: string, input: unknown, context: ToolContext) {
      const { phase: _phase, ...request } = await payload(
        "validate",
        id,
        input,
        context,
      );
      return service.methods.validate!.call(request, scope(context)) as Promise<
        import("@anypal/contracts/tool-provider").ToolProviderValidation
      >;
    },
    async invoke(id: string, input: unknown, context: ToolContext) {
      const preparation = await prepare(id, input, context);
      try {
        return await execute(id, preparation, context);
      } finally {
        await release(preparation.id, context);
      }
    },
    async close() {
      await lifetime.dispose();
    },
  };
}
