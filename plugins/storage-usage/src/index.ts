import { StorageManagement } from "./management";
import type {
  PluginModule,
  PluginPermissionDefinition,
} from "@yomni/contracts/plugin";
import {
  STORAGE_USAGE_CONTRACT,
  STORAGE_MANAGEMENT_CONTRACT,
  type NativeStorageUsage,
} from "@yomni/contracts/storage-usage";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { z } from "zod";
import { StorageUsageService } from "./storage-usage";
import { workspaceStorageUsage } from "./workspace-storage";
import manifest from "../yomni-manifest.json";
const workspaceTarget = z
  .object({ projectId: z.string().min(1).max(80) })
  .strict();

export const activate: PluginModule["activate"] = async (host) => {
  const management = new StorageManagement(host);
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
    slotContributions: manifest.declarations.consumes
      .slots as import("@yomni/contracts").PluginSlotContribution[],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      "yomni.storage-usage.management": {
        ...STORAGE_MANAGEMENT_CONTRACT,
        methods: Object.fromEntries(
          (["open", "clear", "configure"] as const).map((operation) => [
            operation,
            {
              requiredPermissions: ["yomni.native-storage.manage"],
              call: (
                input: unknown,
                context: import("@yomni/contracts/plugin").ServiceCallContext,
              ) => {
                assertServiceCallPermissions(context, [
                  "yomni.native-storage.manage",
                ]);
                return management.action(operation, input, context);
              },
            },
          ]),
        ),
      },
      "yomni.storage-usage.query": {
        ...STORAGE_USAGE_CONTRACT,
        methods: {
          ...Object.fromEntries(
            (["read", "refresh", "areas"] as const).map((operation) => [
              operation,
              {
                requiredPermissions: ["yomni.storage-usage.read"],
                call: async (
                  input: unknown,
                  context: import("@yomni/contracts/plugin").ServiceCallContext,
                ) => {
                  if (
                    operation === "read" ||
                    operation === "refresh" ||
                    operation === "areas"
                  )
                    z.object({}).strict().parse(input);
                  assertServiceCallPermissions(
                    context,
                    ["yomni.storage-usage.read"],
                    {
                      readOnly:
                        operation === "read" ||
                        operation === "refresh" ||
                        operation === "areas",
                    },
                  );
                  if (operation === "areas") return management.areas(context);
                  return service[operation]();
                },
              },
            ]),
          ),
          workspaceUsage: {
            requiredPermissions: ["yomni.storage-usage.read"],
            call: async (input, context) => {
              assertServiceCallPermissions(
                context,
                ["yomni.storage-usage.read"],
                {
                  readOnly: true,
                },
              );
              const { projectId } = workspaceTarget.parse(input);
              if (context.projectId && context.projectId !== projectId)
                return { unavailable: true };
              const signal = AbortSignal.any([
                context.signal,
                context.callerAuthority.signal,
                host.signal,
              ]);
              return workspaceStorageUsage(
                host.services?.projects,
                projectId,
                signal,
              );
            },
          },
        },
        events: {
          changed: {
            requiredPermissions: ["yomni.storage-usage.read"],
            subscribe: (emit, context) => {
              assertServiceCallPermissions(
                context,
                ["yomni.storage-usage.read"],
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
