import type {
  PluginModule,
  PluginPermissionDefinition,
} from "@anypal/contracts/plugin";
import {
  STORAGE_USAGE_CONTRACT,
  type NativeStorageUsage,
} from "@anypal/contracts/storage-usage";
import { assertServiceCallPermissions } from "@anypal/plugin-sdk";
import { z } from "zod";
import { StorageUsageService } from "./storage-usage";
import manifest from "../pal-manifest.json";
export const activate: PluginModule["activate"] = async (host) => {
  const service = new StorageUsageService(
    () =>
      host.services!.nativeStorage!.call(
        "measure",
        {},
        { signal: host.signal, timeoutMs: 120000 },
      ) as Promise<NativeStorageUsage>,
    host.signal,
  );
  host.lifetime.finalize(() => service.flush());
  host.lifetime.defer(() => service.close());
  return {
    slotContributions: manifest.declarations.consumes.slots as import("@anypal/contracts").PluginSlotContribution[],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      "pal.storage-usage.query": {
        ...STORAGE_USAGE_CONTRACT,
        methods: Object.fromEntries(
          (["read", "refresh"] as const).map((operation) => [
            operation,
            {
              requiredPermissions: ["pal.storage-usage.read"],
              call: async (
                input: unknown,
                context: import("@anypal/contracts/plugin").ServiceCallContext,
              ) => {
                z.object({}).strict().parse(input);
                assertServiceCallPermissions(
                  context,
                  ["pal.storage-usage.read"],
                  { readOnly: true },
                );
                return service[operation]();
              },
            },
          ]),
        ),
        events: {
          changed: {
            requiredPermissions: ["pal.storage-usage.read"],
            subscribe: (emit, context) => {
              assertServiceCallPermissions(
                context,
                ["pal.storage-usage.read"],
                { readOnly: true },
              );
              return service.subscribe(emit);
            },
          },
        },
      },
    },
  };
};
