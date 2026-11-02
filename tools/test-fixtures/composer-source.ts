import { randomUUID } from "node:crypto";
import { ResourceLifetime } from "@anypal/plugin-host";
import { createComposerSource } from "@anypal/plugin-sdk/composer-source";
import type {
  PluginContext,
  ServiceCallContext,
} from "@anypal/contracts/plugin";
import type {
  ComposerContribution,
  ComposerOperation,
  ComposerRequest,
  ComposerSourceCatalog,
} from "@anypal/contracts/composer";
/** Local source protocol validation double. This is not proof of runtime admission, UI provenance or integration. */
export function composerSourceFixture(
  owner: string,
  entries: readonly ComposerContribution[],
  permissions: readonly string[] = [],
) {
  const lifetime = new ResourceLifetime(),
    grantedPermissions = new Set(permissions);
  const host = {
    pluginId: owner,
    signal: lifetime.signal,
    lifetime,
    storagePath: "",
    grantedPermissions,
  } as PluginContext;
  const service = createComposerSource(host, entries);
  const caller = (
    scope: { projectId?: string; sessionId?: string } = {},
  ): ServiceCallContext => ({
    caller: "example.composer",
    depth: 0,
    signal: lifetime.signal,
    ownerSignal: lifetime.signal,
    authorizationSignal: lifetime.signal,
    ...scope,
    callerAuthority: {
      pluginId: "example.composer",
      grantedPermissions: ["pal.composer.read", "pal.composer.coordinate"],
      manifest: {
        id: "example.composer",
        permissions: ["pal.composer.read", "pal.composer.coordinate"],
        provides: {
          "example.composer.operations": {
            contract: "pal.composer.operations",
            apiVersion: 1,
            transport: "clone",
          },
        },
      } as never,
      signal: lifetime.signal,
      available: () => !lifetime.signal.aborted,
    },
  });
  const catalog = async () =>
    service.methods.catalog!.call(
      {},
      caller(),
    ) as Promise<ComposerSourceCatalog>;
  return {
    catalog,
    grantedPermissions,
    close: () => lifetime.dispose(),
    call: async (
      id: string,
      operation: ComposerOperation,
      request: ComposerRequest,
      scope?: { projectId?: string; sessionId?: string },
    ) =>
      service.methods.call!.call(
        {
          id,
          operation,
          request,
          revision: (await catalog()).revision,
          context: { operationId: randomUUID() },
        },
        caller(scope),
      ),
  };
}
