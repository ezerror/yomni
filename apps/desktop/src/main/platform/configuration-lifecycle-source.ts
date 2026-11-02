import { z } from "zod";
import type { PluginSource } from "@anypal/plugin-host";
import type { PluginAccessDefinition } from "@anypal/contracts";
import {
  CONFIGURATION_LIFECYCLE_CONTRACT as CONTRACT,
  CONFIGURATION_CLEANUP_PERMISSION as PERMISSION,
  type ConfigurationCleanupScope,
} from "@anypal/contracts/configuration-lifecycle";
export const CONFIGURATION_LIFECYCLE_OWNER = "pal.configuration";
export function configurationLifecycleSource(ports: {
  forget(scope: ConfigurationCleanupScope): Promise<void>;
}): PluginSource {
  const permission = {
    id: PERMISSION,
    title: "Remove scoped configuration",
    description:
      "Remove saved plugin configuration belonging to a released data scope",
    scope: "global" as const,
  };
  const display = {
    title: permission.title,
    description: permission.description,
    locales: {
      zh: {
        title: "移除指定范围的配置",
        description: "移除已释放数据范围关联的插件配置",
      },
    },
    scope: "global" as const,
    effect: "write" as const,
    group: {
      id: CONFIGURATION_LIFECYCLE_OWNER,
      title: "Configuration lifecycle",
      locales: { zh: { title: "配置生命周期" } },
    },
  };
  const access: PluginAccessDefinition[] = [
    {
      id: PERMISSION,
      ...display,
      target: { kind: "permission", id: PERMISSION },
    },
    {
      id: `${CONFIGURATION_LIFECYCLE_OWNER}.forget`,
      ...display,
      target: {
        kind: "service-method",
        contract: CONTRACT.contract,
        operation: "forget",
      },
    },
  ];
  return {
    manifest: {
      id: CONFIGURATION_LIFECYCLE_OWNER,
      name: "Configuration lifecycle",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [PERMISSION],
      contributions: ["permissions", "services"],
      declarations: { provides: { permissions: [permission], access } },
      provides: { [`${CONFIGURATION_LIFECYCLE_OWNER}.lifecycle`]: CONTRACT },
    },
    load: async () => ({
      activate: async () => ({
        permissions: [permission],
        services: {
          [`${CONFIGURATION_LIFECYCLE_OWNER}.lifecycle`]: {
            ...CONTRACT,
            methods: {
              forget: {
                requiredPermissions: [PERMISSION],
                call: async (input) => {
                  const field = z.string().min(1);
                  const { scope } = z
                    .object({
                      scope: z.union([
                        z.object({ projectId: field }).strict(),
                        z.object({ sessionId: field }).strict(),
                        z.object({ pluginId: field }).strict(),
                      ]),
                    })
                    .strict()
                    .parse(input);
                  return ports.forget(scope);
                },
              },
            },
          },
        },
      }),
    }),
  };
}
