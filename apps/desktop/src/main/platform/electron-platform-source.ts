import type { PluginSource } from "@anypal/plugin-host";
import { z } from "zod";
import { SECURE_STORAGE_CONTRACT } from "@anypal/contracts/secure-storage";

export const ELECTRON_PLATFORM_OWNER = "pal.platform-electron";
export const PLATFORM_SHELL_CONTRACT = {
  contract: "pal.platform.shell",
  apiVersion: 1,
} as const;
export const PLATFORM_OPENERS_CONTRACT = {
  contract: "pal.openers.registry",
  apiVersion: 1,
} as const;

/** Electron supplies primitives; callers choose their own paths and application workflows. */
export interface ElectronPlatformPorts {
  readonly shell: {
    openPath(path: string): Promise<string>;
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
const openerInput = pathInput.extend({ id: z.string().min(1) }).strict();
const emptyInput = z.object({}).strict();
const plaintextInput = z.object({ value: z.string() }).strict();
const ciphertextInput = z.object({ ciphertext: z.string().min(1) }).strict();
const group = {
  id: "pal.platform",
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
        "pal.process.spawn",
        "pal.fs.read",
        "pal.storage.read",
        "pal.storage.write",
      ],
      contributions: ["services"],
      provides: {
        [`${ELECTRON_PLATFORM_OWNER}.shell`]: PLATFORM_SHELL_CONTRACT,
        [`${ELECTRON_PLATFORM_OWNER}.openers`]: PLATFORM_OPENERS_CONTRACT,
        [`${ELECTRON_PLATFORM_OWNER}.secure-storage`]: SECURE_STORAGE_CONTRACT,
      },
      declarations: {
        provides: {
          access: [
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
            services: {
              [`${ELECTRON_PLATFORM_OWNER}.secure-storage`]: {
                ...SECURE_STORAGE_CONTRACT,
                methods: {
                  status: {
                    requiredPermissions: ["pal.storage.read"],
                    call: async (raw) => {
                      emptyInput.parse(raw);
                      return {
                        available: ports.secureStorage?.available() === true,
                      };
                    },
                  },
                  encrypt: {
                    requiredPermissions: ["pal.storage.write"],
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
                    requiredPermissions: ["pal.storage.read"],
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
                  openPath: {
                    requiredPermissions: ["pal.process.spawn"],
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
                    requiredPermissions: ["pal.fs.read"],
                    async call(raw, scope) {
                      emptyInput.parse(raw);
                      scope.signal.throwIfAborted();
                      return ports.openers.list(scope.projectId);
                    },
                  },
                  open: {
                    requiredPermissions: ["pal.process.spawn"],
                    timeoutMs: 15_000,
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
