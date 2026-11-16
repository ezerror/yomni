import { PLATFORM_WINDOW_DELIVERY_CONTRACT } from "@yomni/contracts/platform-window";
import {
  PLATFORM_WINDOW_CONTENT_KIND,
  PLATFORM_MAIN_WINDOW_SLOT,
  PLATFORM_APPLICATION_CONTRACT,
  type PlatformApplicationInfo,
} from "@yomni/contracts/platform-window";
import type { PluginSource } from "@yomni/plugin-host";
import { z } from "zod";
import { SECURE_STORAGE_CONTRACT } from "@yomni/contracts/secure-storage";
import {
  IMAGE_CODEC_CONTRACT,
  type ImageCodecInspection,
  type ImageCodecTransformInput,
  type ImageCodecTransformResult,
} from "@yomni/contracts/image-codec";

export const ELECTRON_PLATFORM_OWNER = "yomni.platform-electron";
export const PLATFORM_SHELL_CONTRACT = {
  contract: "yomni.platform.shell",
  apiVersion: 1,
} as const;
export const PLATFORM_OPENERS_CONTRACT = {
  contract: "yomni.openers.registry",
  apiVersion: 1,
} as const;

/** Electron supplies primitives; callers choose their own paths and application workflows. */
export interface ElectronPlatformPorts {
  readonly windowDelivery?: {
    deliver(
      topic: string,
      payload: unknown,
      source: string,
      signal: AbortSignal,
    ): Promise<unknown>;
  };
  readonly application?: { info(): PlatformApplicationInfo; quit(): void };
  readonly images?: {
    inspect(
      bytes: Uint8Array,
    ): ImageCodecInspection | Promise<ImageCodecInspection>;
    transform?(
      input: ImageCodecTransformInput,
    ): ImageCodecTransformResult | Promise<ImageCodecTransformResult>;
  };
  readonly shell: {
    openPath(path: string): Promise<string>;
    openExternal?(url: string): Promise<void>;
  };
  readonly openers: {
    list(projectId?: string): Promise<readonly { id: string; label: string }[]>;
    open(id: string, path: string, projectId?: string): Promise<boolean>;
  };
  readonly secureStorage?: {
    available(): boolean;
    encrypt(value: string): string | Promise<string>;
    decrypt(ciphertext: string): string | Promise<string>;
  };
}

const pathInput = z.object({ path: z.string().min(1) }).strict();
const externalInput = z.object({ url: z.string().url() }).strict();
const openerInput = pathInput.extend({ id: z.string().min(1) }).strict();
const emptyInput = z.object({}).strict();
const plaintextInput = z.object({ value: z.string() }).strict();
const ciphertextInput = z.object({ ciphertext: z.string().min(1) }).strict();
const windowKinds: readonly import("@yomni/contracts").PluginKindDefinition[] =
  [
    {
      id: PLATFORM_WINDOW_CONTENT_KIND,
      version: 1,
      mode: "ui",
      contextSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      contentSchema: {
        type: "object",
        properties: { frontend: { type: "string", minLength: 1 } },
        required: ["frontend"],
        additionalProperties: false,
      },
    },
  ];
const windowSlots: readonly import("@yomni/contracts").PluginSlotDefinition[] =
  [
    {
      id: PLATFORM_MAIN_WINDOW_SLOT,
      version: 1,
      kind: { id: PLATFORM_WINDOW_CONTENT_KIND, version: 1 },
    },
  ];
const group = {
  id: "yomni.platform",
  title: "Desktop platform",
  locales: { zh: { title: "桌面平台" } },
};

/** The composition mounts this source through the same loader and service bindings as every plugin. */
export function electronPlatformSource(
  ports: ElectronPlatformPorts,
): PluginSource {
  return {
    manifest: {
      apiVersion: 1,
      id: ELECTRON_PLATFORM_OWNER,
      name: "Electron platform",
      version: "1.0.0",
      main: "embedded",
      category: "system",
      permissions: [
        "yomni.process.spawn",
        "yomni.fs.read",
        "yomni.storage.read",
        "yomni.storage.write",
      ],
      contributions: ["services", "kinds", "slots"],
      provides: {
        [`${ELECTRON_PLATFORM_OWNER}.window-delivery`]:
          PLATFORM_WINDOW_DELIVERY_CONTRACT,
        [`${ELECTRON_PLATFORM_OWNER}.application`]:
          PLATFORM_APPLICATION_CONTRACT,
        [`${ELECTRON_PLATFORM_OWNER}.shell`]: PLATFORM_SHELL_CONTRACT,
        [`${ELECTRON_PLATFORM_OWNER}.openers`]: PLATFORM_OPENERS_CONTRACT,
        [`${ELECTRON_PLATFORM_OWNER}.secure-storage`]: SECURE_STORAGE_CONTRACT,
        [`${ELECTRON_PLATFORM_OWNER}.images`]: IMAGE_CODEC_CONTRACT,
      },
      declarations: {
        provides: {
          kinds: windowKinds,
          slots: windowSlots,
          access: [
            {
              id: `${ELECTRON_PLATFORM_OWNER}.window-delivery`,
              group,
              title: "Deliver window data",
              description:
                "Deliver an opaque request to the current application window and await its response",
              locales: {
                zh: {
                  title: "向窗口传递数据",
                  description: "向当前应用窗口传递请求并等待响应",
                },
              },
              effect: "write",
              scope: "global",
              target: {
                kind: "service-method",
                contract: PLATFORM_WINDOW_DELIVERY_CONTRACT.contract,
                operation: "deliver",
              },
            },
            {
              id: `${ELECTRON_PLATFORM_OWNER}.application-info`,
              group,
              title: "Read application information",
              description:
                "Read the installed application version and native runtime locations",
              locales: {
                zh: {
                  title: "读取应用信息",
                  description: "读取已安装应用版本和原生运行环境位置",
                },
              },
              effect: "read",
              scope: "global",
              target: {
                kind: "service-method",
                contract: PLATFORM_APPLICATION_CONTRACT.contract,
                operation: "info",
              },
            },
            {
              id: `${ELECTRON_PLATFORM_OWNER}.application-quit`,
              group,
              title: "Exit the application",
              description: "Request the normal application exit flow",
              locales: {
                zh: { title: "退出应用", description: "请求正常退出应用" },
              },
              effect: "write",
              scope: "global",
              target: {
                kind: "service-method",
                contract: PLATFORM_APPLICATION_CONTRACT.contract,
                operation: "quit",
              },
            },
            {
              id: `${ELECTRON_PLATFORM_OWNER}.inspect-image`,
              group,
              title: "Inspect image bytes",
              description:
                "Decode supplied image bytes and read their dimensions",
              locales: {
                zh: {
                  title: "检查图片内容",
                  description: "解码调用方提供的图片内容并读取尺寸",
                },
              },
              effect: "read",
              scope: "global",
              target: {
                kind: "service-method",
                contract: IMAGE_CODEC_CONTRACT.contract,
                operation: "inspect",
              },
            },
            {
              id: `${ELECTRON_PLATFORM_OWNER}.transform-image`,
              group,
              title: "Resize image bytes",
              description:
                "Resize or crop supplied image bytes and return a PNG image",
              locales: {
                zh: {
                  title: "调整图片尺寸",
                  description:
                    "缩放或裁剪调用方提供的图片内容，并返回 PNG 图片",
                },
              },
              effect: "read",
              scope: "global",
              target: {
                kind: "service-method",
                contract: IMAGE_CODEC_CONTRACT.contract,
                operation: "transform",
              },
            },
            ...(
              [
                [
                  "status",
                  "Check secure storage",
                  "Check whether the OS can protect saved data",
                  "检查安全存储",
                  "检查操作系统是否可以保护保存的数据",
                  "read",
                ],
                [
                  "encrypt",
                  "Encrypt a value",
                  "Protect a value with OS-backed encryption",
                  "加密数据",
                  "使用操作系统提供的能力加密数据",
                  "write",
                ],
                [
                  "decrypt",
                  "Decrypt a value",
                  "Read a value protected with OS-backed encryption",
                  "解密数据",
                  "读取由操作系统加密保护的数据",
                  "read",
                ],
              ] as const
            ).map(
              ([
                operation,
                title,
                description,
                zhTitle,
                zhDescription,
                effect,
              ]) => ({
                id: `${ELECTRON_PLATFORM_OWNER}.secure-${operation}`,
                group,
                title,
                description,
                locales: { zh: { title: zhTitle, description: zhDescription } },
                effect,
                scope: "global" as const,
                target: {
                  kind: "service-method" as const,
                  contract: SECURE_STORAGE_CONTRACT.contract,
                  operation,
                },
              }),
            ),
            {
              id: `${ELECTRON_PLATFORM_OWNER}.open-external`,
              group,
              title: "Open an external URL",
              description: "Open a caller-selected URL with the system handler",
              locales: {
                zh: {
                  title: "打开外部链接",
                  description: "使用系统应用打开调用方选择的链接",
                },
              },
              effect: "external",
              scope: "global",
              target: {
                kind: "service-method",
                contract: PLATFORM_SHELL_CONTRACT.contract,
                operation: "openExternal",
              },
            },
            {
              id: `${ELECTRON_PLATFORM_OWNER}.open-path`,
              group,
              title: "Open a local path",
              description:
                "Open a file or directory with the system default application",
              locales: {
                zh: {
                  title: "打开本地路径",
                  description: "使用系统默认应用打开文件或目录",
                },
              },
              effect: "external",
              scope: "global",
              target: {
                kind: "service-method",
                contract: PLATFORM_SHELL_CONTRACT.contract,
                operation: "openPath",
              },
            },
            {
              id: `${ELECTRON_PLATFORM_OWNER}.list-openers`,
              group,
              title: "List available applications",
              description:
                "Read application launchers available in the requested scope",
              locales: {
                zh: {
                  title: "列出可用应用",
                  description: "读取请求范围内可用的应用启动器",
                },
              },
              effect: "read",
              scope: "global",
              target: {
                kind: "service-method",
                contract: PLATFORM_OPENERS_CONTRACT.contract,
                operation: "list",
              },
            },
            {
              id: `${ELECTRON_PLATFORM_OWNER}.open-with`,
              group,
              title: "Open with an application",
              description:
                "Open a caller-selected path with an available application launcher",
              locales: {
                zh: {
                  title: "使用应用打开",
                  description: "使用可用的应用启动器打开调用方选择的路径",
                },
              },
              effect: "execute",
              scope: "global",
              target: {
                kind: "service-method",
                contract: PLATFORM_OPENERS_CONTRACT.contract,
                operation: "open",
              },
            },
          ],
        },
      },
    },
    async load() {
      return {
        async activate() {
          return {
            kinds: windowKinds,
            slots: windowSlots,
            services: {
              [`${ELECTRON_PLATFORM_OWNER}.window-delivery`]: {
                ...PLATFORM_WINDOW_DELIVERY_CONTRACT,
                methods: {
                  deliver: {
                    requiredPermissions: [],
                    call: async (raw, context) => {
                      const { topic, payload } = z
                        .object({
                          topic: z.string().min(1),
                          payload: z.unknown(),
                        })
                        .strict()
                        .parse(raw);
                      context.signal.throwIfAborted();
                      if (!ports.windowDelivery)
                        throw new Error(
                          "Open this action from an application window",
                        );
                      return ports.windowDelivery.deliver(
                        topic,
                        payload,
                        context.caller,
                        context.signal,
                      );
                    },
                  },
                },
              },
              [`${ELECTRON_PLATFORM_OWNER}.application`]: {
                ...PLATFORM_APPLICATION_CONTRACT,
                methods: {
                  info: {
                    requiredPermissions: ["yomni.fs.read"],
                    call: async (raw) => {
                      emptyInput.parse(raw);
                      if (!ports.application)
                        throw new Error(
                          "Native application information unavailable",
                        );
                      return ports.application.info();
                    },
                  },
                  quit: {
                    requiredPermissions: ["yomni.process.spawn"],
                    call: async (raw) => {
                      emptyInput.parse(raw);
                      if (!ports.application)
                        throw new Error(
                          "Native application controls unavailable",
                        );
                      ports.application.quit();
                    },
                  },
                },
              },
              [`${ELECTRON_PLATFORM_OWNER}.images`]: {
                ...IMAGE_CODEC_CONTRACT,
                methods: {
                  transform: {
                    requiredPermissions: ["yomni.fs.read"],
                    call: async (raw, context) => {
                      const input = z
                        .object({
                          bytes: z.instanceof(Uint8Array),
                          width: z.number().int().positive(),
                          height: z.number().int().positive(),
                          fit: z.enum(["cover", "contain"]),
                          format: z.literal("png"),
                        })
                        .strict()
                        .parse(raw);
                      context.signal.throwIfAborted();
                      if (!ports.images?.transform)
                        throw new Error("System image transformer unavailable");
                      return ports.images.transform(input);
                    },
                  },
                  inspect: {
                    requiredPermissions: ["yomni.fs.read"],
                    call: async (raw, context) => {
                      const { bytes } = z
                        .object({ bytes: z.instanceof(Uint8Array) })
                        .strict()
                        .parse(raw);
                      context.signal.throwIfAborted();
                      if (!ports.images)
                        throw new Error("System image decoder unavailable");
                      return ports.images.inspect(bytes);
                    },
                  },
                },
              },
              [`${ELECTRON_PLATFORM_OWNER}.secure-storage`]: {
                ...SECURE_STORAGE_CONTRACT,
                methods: {
                  status: {
                    requiredPermissions: ["yomni.storage.read"],
                    call: async (raw) => {
                      emptyInput.parse(raw);
                      return {
                        available: ports.secureStorage?.available() === true,
                      };
                    },
                  },
                  encrypt: {
                    requiredPermissions: ["yomni.storage.write"],
                    call: async (raw, context) => {
                      const { value } = plaintextInput.parse(raw);
                      context.signal.throwIfAborted();
                      if (!ports.secureStorage?.available())
                        throw new Error("OS secure storage unavailable");
                      return {
                        ciphertext: await ports.secureStorage.encrypt(value),
                      };
                    },
                  },
                  decrypt: {
                    requiredPermissions: ["yomni.storage.read"],
                    call: async (raw, context) => {
                      const { ciphertext } = ciphertextInput.parse(raw);
                      context.signal.throwIfAborted();
                      if (!ports.secureStorage?.available())
                        throw new Error("OS secure storage unavailable");
                      return {
                        value: await ports.secureStorage.decrypt(ciphertext),
                      };
                    },
                  },
                },
              },
              [`${ELECTRON_PLATFORM_OWNER}.shell`]: {
                ...PLATFORM_SHELL_CONTRACT,
                methods: {
                  openExternal: {
                    requiredPermissions: ["yomni.process.spawn"],
                    async call(raw, scope) {
                      const { url } = externalInput.parse(raw);
                      scope.signal.throwIfAborted();
                      if (!ports.shell.openExternal)
                        throw new Error("System URL handler unavailable");
                      await ports.shell.openExternal(url);
                    },
                  },
                  openPath: {
                    requiredPermissions: ["yomni.process.spawn"],
                    async call(raw, scope) {
                      const { path } = pathInput.parse(raw);
                      scope.signal.throwIfAborted();
                      return ports.shell.openPath(path);
                    },
                  },
                },
              },
              [`${ELECTRON_PLATFORM_OWNER}.openers`]: {
                ...PLATFORM_OPENERS_CONTRACT,
                methods: {
                  list: {
                    requiredPermissions: ["yomni.fs.read"],
                    async call(raw, scope) {
                      emptyInput.parse(raw);
                      scope.signal.throwIfAborted();
                      return ports.openers.list(scope.projectId);
                    },
                  },
                  open: {
                    requiredPermissions: ["yomni.process.spawn"],

                    async call(raw, scope) {
                      const { id, path } = openerInput.parse(raw);
                      scope.signal.throwIfAborted();
                      return ports.openers.open(id, path, scope.projectId);
                    },
                  },
                },
              },
            },
          };
        },
      };
    },
  };
}
