import type { PluginSource } from "@anypal/plugin-host";
import {
  UI_FRAMES_CONTRACT,
  UI_NATIVE_BINDINGS_CONTRACT,
  UI_FRAMES_READ_PERMISSION,
  UI_FRAMES_WRITE_PERMISSION,
  type PluginUiFrameSnapshot,
} from "@anypal/contracts/ui-frames";
import { z } from "zod";

export const UI_FRAMES_OWNER = "pal.ui-frames";
export function uiFramesSource(ports: {
  nativeBindings?(): readonly import("@anypal/contracts/ui-frames").NativeUiBinding[];
  snapshot(id: string): Promise<PluginUiFrameSnapshot>;
  action(
    id: string,
    action: { id: string; value?: string },
  ): Promise<import("@anypal/contracts").PluginUiView>;
}): PluginSource {
  const definition = {
    id: UI_FRAMES_READ_PERMISSION,
    title: "Read mounted plugin views",
    description:
      "Read the current data and bindings of a view mounted in the calling window",
    scope: "global" as const,
  };
  const write = {
    id: UI_FRAMES_WRITE_PERMISSION,
    title: "Use mounted plugin views",
    description:
      "Submit a declared action to a view mounted in the calling window",
    scope: "global" as const,
  };
  const group = {
    id: UI_FRAMES_OWNER,
    title: "Plugin views",
    locales: { zh: { title: "插件界面" } },
  };
  const text = {
    title: definition.title,
    description: definition.description,
    locales: {
      zh: {
        title: "读取已打开的插件界面",
        description: "读取调用窗口内插件界面的当前数据和绑定",
      },
    },
    effect: "read" as const,
    scope: "global" as const,
    group,
  };
  return {
    manifest: {
      id: UI_FRAMES_OWNER,
      name: "Native plugin views",
      apiVersion: 1,
      version: "1.0.0",
      main: "embedded",
      permissions: [UI_FRAMES_READ_PERMISSION, UI_FRAMES_WRITE_PERMISSION],
      contributions: ["permissions", "services"],
      provides: {
        [`${UI_FRAMES_OWNER}.snapshot`]: UI_FRAMES_CONTRACT,
        [`${UI_FRAMES_OWNER}.native-bindings`]: UI_NATIVE_BINDINGS_CONTRACT,
      },
      declarations: {
        provides: {
          permissions: [definition, write],
          access: [
            {
              id: UI_FRAMES_READ_PERMISSION,
              ...text,
              target: { kind: "permission", id: UI_FRAMES_READ_PERMISSION },
            },
            {
              id: `${UI_FRAMES_OWNER}.native-bindings`,
              ...text,
              title: "Read native view bindings",
              description:
                "Read which native resources are attached to plugin views",
              locales: {
                zh: {
                  title: "读取原生界面绑定",
                  description: "读取已附着到插件界面的原生资源信息",
                },
              },
              target: {
                kind: "service-method",
                contract: UI_NATIVE_BINDINGS_CONTRACT.contract,
                operation: "list",
              },
            },
            {
              id: `${UI_FRAMES_OWNER}.snapshot`,
              ...text,
              target: {
                kind: "service-method",
                contract: UI_FRAMES_CONTRACT.contract,
                operation: "snapshot",
              },
            },
            ...[
              { kind: "permission" as const, id: UI_FRAMES_WRITE_PERMISSION },
              {
                kind: "service-method" as const,
                contract: UI_FRAMES_CONTRACT.contract,
                operation: "action",
              },
            ].map((target, index) => ({
              id:
                target.kind === "permission"
                  ? UI_FRAMES_WRITE_PERMISSION
                  : `${UI_FRAMES_OWNER}.action`,
              title: write.title,
              description: write.description,
              group,
              locales: {
                zh: {
                  title: "操作已打开的插件界面",
                  description: "向调用窗口内的插件界面提交已声明的操作",
                },
              },
              effect: "write" as const,
              scope: "global" as const,
              target,
            })),
          ],
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        permissions: [definition, write],
        services: {
          [`${UI_FRAMES_OWNER}.native-bindings`]: {
            ...UI_NATIVE_BINDINGS_CONTRACT,
            methods: {
              list: {
                requiredPermissions: [UI_FRAMES_READ_PERMISSION],
                call: async (input) => {
                  z.object({}).strict().parse(input);
                  return ports.nativeBindings?.() ?? [];
                },
              },
            },
          },
          [`${UI_FRAMES_OWNER}.snapshot`]: {
            ...UI_FRAMES_CONTRACT,
            methods: {
              snapshot: {
                requiredPermissions: [UI_FRAMES_READ_PERMISSION],
                call: async (input) =>
                  ports.snapshot(
                    z
                      .object({ id: z.string().min(1) })
                      .strict()
                      .parse(input).id,
                  ),
              },
              action: {
                requiredPermissions: [UI_FRAMES_WRITE_PERMISSION],
                call: async (input) => {
                  const value = z
                    .object({
                      id: z.string().min(1),
                      action: z
                        .object({
                          id: z.string().min(1),
                          value: z.string().optional(),
                        })
                        .strict(),
                    })
                    .strict()
                    .parse(input);
                  return ports.action(value.id, {
                    id: value.action.id,
                    ...(value.action.value === undefined
                      ? {}
                      : { value: value.action.value }),
                  });
                },
              },
            },
          },
        },
      }),
    }),
  };
}
