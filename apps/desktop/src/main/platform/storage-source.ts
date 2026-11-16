import { lstat, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import type { PluginSource } from "@yomni/plugin-host";
import {
  NATIVE_STORAGE_USAGE_CONTRACT,
  STORAGE_PROVIDER_CONTRACT,
  NATIVE_STORAGE_LOCATIONS_CONTRACT,
  type NativeStorageUsage,
  type NativeStorageBucket,
} from "@yomni/contracts/storage-usage";
import { z } from "zod";
export const NATIVE_STORAGE_OWNER = "yomni.native-storage";
/** Fixed profile roots. Reports ownership/byte counts, without reading file contents or following links. */
export async function measureNativeStorage(
  root: string,
  pluginStorage: string,
  signal: AbortSignal,
): Promise<NativeStorageUsage> {
  const buckets = new Map<string, NativeStorageBucket>();
  const pending = [root];
  let visited = 0,
    totalBytes = 0;
  while (pending.length) {
    signal.throwIfAborted();
    const path = pending.pop()!;
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        for (const item of await readdir(path)) pending.push(join(path, item));
      } else if (info.isFile()) {
        const plugin = relative(pluginStorage, path).split(sep);
        let bucket: Omit<NativeStorageBucket, "bytes">;
        if (
          plugin.length > 1 &&
          plugin[0] &&
          plugin[0] !== ".." &&
          !relative(pluginStorage, path).startsWith(".." + sep)
        )
          bucket = { kind: "plugin", id: plugin[0], owner: plugin[0] };
        else {
          const location = relative(root, path).split(sep);
          const id =
            location[0] === "cache"
              ? "cache"
              : location[0] === "logs"
                ? "logs"
                : location[0] === "runtime" && location[1] === "electron"
                  ? "electron"
                  : "application";
          bucket = { kind: "native", id };
        }
        const key = `${bucket.kind}:${bucket.id}`,
          old = buckets.get(key);
        buckets.set(key, { ...bucket, bytes: (old?.bytes ?? 0) + info.size });
        totalBytes += info.size;
      }
    } catch (error) {
      if (path === root || (error as NodeJS.ErrnoException).code !== "ENOENT")
        throw error;
    }
    if (++visited % 128 === 0) await yieldTurn();
  }
  return {
    totalBytes,
    buckets: [...buckets.values()].sort((a, b) =>
      `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`),
    ),
    measuredAt: Date.now(),
  };
}
export function storageSource(ports: {
  measure(signal: AbortSignal): Promise<NativeStorageUsage>;
  provider?: import("@yomni/contracts/plugin").PluginService;
  choose?(path: string): Promise<string | undefined>;
  open?(path: string): Promise<void>;
}): PluginSource {
  const permission = {
    id: "yomni.native-storage.read",
    title: "Measure native and plugin storage",
    description:
      "Count bytes in the current application profile and label plugin storage ownership",
    scope: "global" as const,
  };
  const managePermission = {
    id: "yomni.native-storage.manage",
    title: "Manage storage",
    description: "Change storage locations and clear owned cached files",
    scope: "global" as const,
  };
  const text = {
    title: permission.title,
    description: permission.description,
    group: {
      id: NATIVE_STORAGE_OWNER,
      title: "Native storage",
      locales: { zh: { title: "原生存储" } },
    },
    locales: {
      zh: {
        title: "计量原生和插件存储",
        description: "统计当前应用资料目录的字节数并标记插件存储归属",
      },
    },
    effect: "read" as const,
    scope: "global" as const,
  };
  return {
    manifest: {
      id: NATIVE_STORAGE_OWNER,
      name: "Native storage measurement",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [permission.id, "yomni.native-storage.manage"],
      contributions: ["permissions", "services"],
      provides: {
        "yomni.native-storage.usage": NATIVE_STORAGE_USAGE_CONTRACT,
        ...(ports.provider
          ? { "yomni.native-storage.management": STORAGE_PROVIDER_CONTRACT }
          : {}),
        ...(ports.choose
          ? {
              "yomni.native-storage.locations":
                NATIVE_STORAGE_LOCATIONS_CONTRACT,
            }
          : {}),
      },
      declarations: {
        provides: {
          permissions: [permission, managePermission],
          access: [
            {
              id: managePermission.id,
              ...text,
              title: managePermission.title,
              description: managePermission.description,
              locales: {
                zh: {
                  title: "管理存储",
                  description: "更改存储目录并清理所属缓存文件",
                },
              },
              effect: "write",
              target: { kind: "permission", id: managePermission.id },
            },
            ...[
              ...(ports.provider
                ? ["list", "configure", "clear"].map((operation) => ({
                    contract: STORAGE_PROVIDER_CONTRACT.contract,
                    operation,
                  }))
                : []),
              ...(ports.choose
                ? ["choose", "open"].map((operation) => ({
                    contract: NATIVE_STORAGE_LOCATIONS_CONTRACT.contract,
                    operation,
                  }))
                : []),
            ].map(({ contract, operation }) => ({
              id: NATIVE_STORAGE_OWNER + ".management." + operation,
              ...text,
              title:
                operation === "list"
                  ? "Read storage locations"
                  : "Manage storage",
              description: "Manage storage directories and owned cached files",
              locales: {
                zh: {
                  title: operation === "list" ? "读取存储位置" : "管理存储",
                  description: "管理存储目录和所属缓存文件",
                },
              },
              effect:
                operation === "list" ? ("read" as const) : ("write" as const),
              target: { kind: "service-method" as const, contract, operation },
            })),
            {
              id: permission.id,
              ...text,
              target: { kind: "permission", id: permission.id },
            },
            {
              id: "yomni.native-storage.measure",
              ...text,
              target: {
                kind: "service-method",
                contract: NATIVE_STORAGE_USAGE_CONTRACT.contract,
                operation: "measure",
              },
            },
          ],
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        permissions: [permission, managePermission],
        services: {
          ...(ports.choose
            ? {
                "yomni.native-storage.locations": {
                  ...NATIVE_STORAGE_LOCATIONS_CONTRACT,
                  methods: {
                    ...Object.fromEntries(
                      (["choose", "open"] as const).map((operation) => [
                        operation,
                        {
                          requiredPermissions: ["yomni.native-storage.manage"],
                          call: async (input: unknown) => {
                            const { path } = z
                              .object({ path: z.string().min(1).max(4096) })
                              .strict()
                              .parse(input);
                            if (!ports[operation])
                              throw new Error("Storage management unavailable");
                            return ports[operation]!(path);
                          },
                        },
                      ]),
                    ),
                  },
                },
              }
            : {}),
          ...(ports.provider
            ? { "yomni.native-storage.management": ports.provider }
            : {}),
          "yomni.native-storage.usage": {
            ...NATIVE_STORAGE_USAGE_CONTRACT,
            methods: {
              measure: {
                requiredPermissions: [permission.id],

                call: (input, context) => {
                  z.object({}).strict().parse(input);
                  return ports.measure(context.signal);
                },
              },
            },
          },
        },
      }),
    }),
  };
}
