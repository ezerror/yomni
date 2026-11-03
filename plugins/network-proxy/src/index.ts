import type {
  PluginModule,
  PluginPermissionDefinition,
} from "@anypal/contracts/plugin";
import {
  NETWORK_PROXY_QUERY_CONTRACT,
  NETWORK_PROXY_MANAGEMENT_CONTRACT,
} from "@anypal/contracts/network-proxy";
import { NETWORK_TRANSPORT_CONTRACT } from "@anypal/contracts/network-transport";
import { assertServiceCallPermissions } from "@anypal/plugin-sdk";
import { z } from "zod";
import { NetworkPreferences } from "./preferences";
import manifest from "../pal-manifest.json";
const settings = z
  .object({
    mode: z.enum(["system", "direct", "custom"]),
    url: z.string().max(2048).optional(),
    bypass: z.string().max(2048).optional(),
  })
  .strict();
export const activate: PluginModule["activate"] = async (host) => {
  const status = host.services!.nativeStatus!,
    proxy = host.services!.nativeProxy!,
    transport = host.services!.nativeTransport!;
  const service = new NetworkPreferences(host.storagePath, {
    status: () => status.call("status", {}) as never,
    configure: async (value) => {
      await proxy.call("configure", value);
    },
    probe: (value) => proxy.call("probe", value, { timeoutMs: 12000 }) as never,
  });
  host.lifetime.finalize(() => service.flush());
  host.lifetime.defer(() => service.flush());
  await service.initialize();
  return {
    slotContributions: manifest.declarations.consumes.slots as import("@anypal/contracts").PluginSlotContribution[],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      "pal.network-proxy.query": {
        ...NETWORK_PROXY_QUERY_CONTRACT,
        methods: {
          snapshot: {
            requiredPermissions: ["pal.network-proxy.read"],
            call: async (input, context) => {
              z.object({}).strict().parse(input);
              assertServiceCallPermissions(
                context,
                ["pal.network-proxy.read"],
                { readOnly: true },
              );
              return service.snapshot();
            },
          },
        },
      },
      "pal.network-proxy.management": {
        ...NETWORK_PROXY_MANAGEMENT_CONTRACT,
        methods: Object.fromEntries(
          (["save", "test"] as const).map((operation) => [
            operation,
            {
              requiredPermissions: ["pal.network-proxy.manage"],
              call: async (
                input: unknown,
                context: import("@anypal/contracts/plugin").ServiceCallContext,
              ) => {
                assertServiceCallPermissions(
                  context,
                  ["pal.network-proxy.manage"],
                  { readOnly: operation === "test" },
                );
                return service[operation](settings.parse(input));
              },
            },
          ]),
        ),
      },
      "pal.network-proxy.transport": {
        ...NETWORK_TRANSPORT_CONTRACT,
        methods: {
          fetch: {
            requiredPermissions: ["pal.network.fetch"],
            call: async () => {
              throw new Error("Use the network response stream");
            },
            stream: (input, context) => {
              assertServiceCallPermissions(context, ["pal.network.fetch"], {
                readOnly: true,
              });
              return transport.stream("fetch", input, {
                ...(context.projectId ? { projectId: context.projectId } : {}),
                ...(context.sessionId ? { sessionId: context.sessionId } : {}),
                signal: context.signal,
                timeoutMs: 1800000,
              });
            },
          },
        },
      },
    },
  };
};
