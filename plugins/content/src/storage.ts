import { lstat, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  STORAGE_PROVIDER_CONTRACT,
  type StorageArea,
} from "@yomni/contracts/storage-usage";
import type { PluginService } from "@yomni/contracts/plugin";
import { z } from "zod";

export async function storedBytes(
  root: string,
  signal: AbortSignal,
): Promise<number> {
  let bytes = 0;
  const pending = [root];
  while (pending.length) {
    signal.throwIfAborted();
    const file = pending.pop()!;
    const info = await lstat(file).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!info || info.isSymbolicLink()) continue;
    if (info.isFile()) bytes += info.size;
    else if (info.isDirectory())
      for (const name of await readdir(file)) pending.push(join(file, name));
  }
  return bytes;
}
/** Owns only these two managed stores, never external attachment source files. */
export function contentStorage(
  root: string,
  clearCache: () => void,
): PluginService {
  const areas = [
    {
      id: "images",
      title: "Images",
      locales: { zh: "图片" },
      path: join(root, "resources"),
    },
    {
      id: "attachments",
      title: "Attachments",
      locales: { zh: "附件" },
      path: join(root, "attachments"),
    },
  ];
  return {
    ...STORAGE_PROVIDER_CONTRACT,
    methods: {
      list: {
        requiredPermissions: ["yomni.native-storage.read"],
        call: async (input, context) => {
          z.object({}).strict().parse(input);
          return Promise.all(
            areas.map(
              async (area) =>
                ({
                  ...area,
                  kind: "cache",
                  clearable: true,
                  consequence:
                    "Stored files will be permanently deleted. Existing messages and drafts may lose their images or attachments. Original files outside Yomni are kept.",
                  consequenceLocales: {
                    zh: "将永久删除已存储的文件，现有消息和草稿可能无法再显示图片或附件。Yomni 之外的原文件会保留。",
                  },
                  bytes: await storedBytes(area.path, context.signal),
                }) satisfies StorageArea,
            ),
          );
        },
      },
      clear: {
        requiredPermissions: ["yomni.native-storage.manage"],
        call: async (input) => {
          const { id } = z
            .object({ id: z.enum(["images", "attachments"]) })
            .strict()
            .parse(input);
          const area = areas.find((area) => area.id === id)!;
          const info = await lstat(area.path).catch((error) => {
            if (error.code !== "ENOENT") throw error;
            return undefined;
          });
          if (info?.isSymbolicLink())
            throw new Error(
              "Storage directory changed; restart Yomni and retry",
            );
          if (info)
            for (const name of await readdir(area.path))
              await rm(join(area.path, name), { recursive: true, force: true });
          await mkdir(area.path, { recursive: true });
          clearCache();
        },
      },
    },
  };
}

/** Reads/writes and destructive maintenance never overlap, including resource services. */
export function storageGate() {
  let active = 0,
    clearing = false;
  return (services: Record<string, PluginService>) =>
    Object.fromEntries(
      Object.entries(services).map(([name, service]) => [
        name,
        {
          ...service,
          methods: Object.fromEntries(
            Object.entries(service.methods ?? {}).map(([operation, method]) => [
              operation,
              {
                ...method,
                async call(
                  input: unknown,
                  context: Parameters<typeof method.call>[1],
                ) {
                  const exclusive =
                    service.contract === STORAGE_PROVIDER_CONTRACT.contract &&
                    operation === "clear";
                  if (clearing || (exclusive && active > 0))
                    throw new Error(
                      "Storage is busy; wait for current operations and retry",
                    );
                  if (exclusive) clearing = true;
                  active++;
                  try {
                    return await method.call(input, context);
                  } finally {
                    active--;
                    if (exclusive) clearing = false;
                  }
                },
              },
            ]),
          ),
        },
      ]),
    );
}
