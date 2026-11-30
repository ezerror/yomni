import { dialog, shell, session } from "electron";
import { lstat, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  STORAGE_PROVIDER_CONTRACT,
  type StorageArea,
  type StorageConfigureResult,
} from "@yomni/contracts/storage-usage";
import type { PluginService } from "@yomni/contracts/plugin";
import {
  ProfileRelocationBlockedError,
  type ProfileRelocation,
} from "../infrastructure/profile-location";
import { z } from "zod";
import { measureNativeStorage } from "./storage-source";
const read = "yomni.native-storage.read",
  manage = "yomni.native-storage.manage";
export function nativeStorageManagement(
  location: ProfileRelocation,
  restart: () => void,
) {
  const root = location.root,
    cache = join(root, "cache"),
    electron = join(root, "runtime", "electron");
  const bytes = async (path: string, signal: AbortSignal) => {
    try {
      return (await measureNativeStorage(path, "", signal)).totalBytes;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw error;
    }
  };
  const browserRoots = async () => [
    electron,
    ...(
      await readdir(join(electron, "Partitions")).catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return [];
      })
    ).map((name) => join(electron, "Partitions", name)),
  ];
  const provider: PluginService = {
    ...STORAGE_PROVIDER_CONTRACT,
    methods: {
      list: {
        requiredPermissions: [read],
        call: async (input, context) => {
          z.object({}).strict().parse(input);
          let browserBytes = 0;
          for (const directory of await browserRoots())
            for (const name of ["Cache", "Code Cache"])
              browserBytes += await bytes(
                join(directory, name),
                context.signal,
              );
          return [
            {
              id: "profile",
              title: "Application data directory",
              locales: { zh: "应用资料目录" },
              kind: "directory",
              path: root,
              configurable: !location.explicit,
              restart: true,
              consequence:
                "Yomni will close, copy and verify your data, then restart in the selected empty directory. The original directory is kept until you remove it.",
              consequenceLocales: {
                zh: "Yomni 将关闭，复制并校验资料，然后从所选的空目录重启。原目录会保留，确认后可自行删除。",
              },
            },
            {
              id: "browser",
              title: "Browser cache",
              locales: { zh: "浏览器缓存" },
              kind: "cache",
              path: electron,
              bytes: browserBytes,
              clearable: true,
              consequence:
                "Cached web resources will be downloaded again. Accounts, cookies and plugin browser data are kept.",
              consequenceLocales: {
                zh: "网页资源会在需要时重新下载。账户、Cookie 和插件浏览器数据会保留。",
              },
            },
            {
              id: "cache",
              title: "Application cache",
              locales: { zh: "应用缓存" },
              kind: "cache",
              path: cache,
              bytes: await bytes(cache, context.signal),
              clearable: true,
              consequence:
                "Cached application files will be permanently deleted.",
              consequenceLocales: { zh: "将永久删除应用缓存文件。" },
            },
          ] satisfies StorageArea[];
        },
      },
      configure: {
        requiredPermissions: [manage],
        call: async (input): Promise<StorageConfigureResult> => {
          const value = z
            .object({
              id: z.literal("profile"),
              path: z.string().min(1).max(4096).nullable(),
            })
            .strict()
            .parse(input);
          try {
            if (await location.request(value.path))
              setTimeout(restart, 250).unref();
          } catch (error) {
            if (error instanceof ProfileRelocationBlockedError)
              return { blockedReason: error.reason };
            throw error;
          }
        },
      },
      clear: {
        requiredPermissions: [manage],
        call: async (input) => {
          const { id } = z
            .object({ id: z.enum(["browser", "cache"]) })
            .strict()
            .parse(input);
          if (id === "browser") {
            for (const directory of await browserRoots()) {
              const info = await lstat(directory).catch(() => undefined);
              if (!info || info.isSymbolicLink()) continue;
              const browser =
                directory === electron
                  ? session.defaultSession
                  : session.fromPath(directory);
              await browser.clearCache();
              await browser.clearCodeCaches({});
            }
          } else {
            await mkdir(cache, { recursive: true });
            if ((await lstat(cache)).isSymbolicLink())
              throw new Error("Cache location changed; restart and retry");
            for (const name of await readdir(cache))
              await rm(join(cache, name), { recursive: true, force: true });
          }
        },
      },
    },
  };
  return {
    provider,
    choose: async (path: string) => {
      const result = await dialog.showOpenDialog({
        defaultPath: path,
        properties: ["openDirectory", "createDirectory"],
      });
      return result.canceled ? undefined : result.filePaths[0];
    },
    open: async (path: string) => {
      await mkdir(path, { recursive: true });
      const error = await shell.openPath(path);
      if (error) throw new Error("Could not open this directory");
    },
  };
}
