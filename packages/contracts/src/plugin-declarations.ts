import type { PluginCommandContribution, PluginPermission } from "./plugins";
import type {
  PluginKindDefinition,
  PluginSlotContribution,
  PluginSlotDefinition,
} from "./plugin-slots";

export interface PluginPermissionDefinition {
  readonly id: PluginPermission;
  readonly title: string;
  readonly description: string;
  readonly scope: "filesystem" | "project" | "global";
}
export type PluginCommandDeclaration = Omit<
  PluginCommandContribution,
  "run" | "resolveAccountMenu"
>;

/** Display metadata shared by business groups and optional descriptive tags. */
export interface PluginAccessLabel {
  readonly id: string;
  readonly title: string;
  readonly locales?: Readonly<Record<string, { readonly title?: string }>>;
}

export type PluginAccessEffect =
  | "read"
  | "write"
  | "observe"
  | "external"
  | "execute";

/** Describes an operation offered by any provider, including built-in providers. */
export interface PluginAccessDefinition {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly locales?: Readonly<
    Record<string, { readonly title?: string; readonly description?: string }>
  >;
  readonly group?: PluginAccessLabel;
  readonly tags?: readonly PluginAccessLabel[];
  /** Primary effect, retained for consumers of the original declaration format. */
  readonly effect: PluginAccessEffect;
  /** All effects of a compound operation, including the primary effect. */
  readonly effects?: readonly PluginAccessEffect[];
  readonly scope: "filesystem" | "project" | "conversation" | "global";
  readonly target:
    | { readonly kind: "permission"; readonly id: PluginPermission }
    | { readonly kind: "command"; readonly id: string }
    | {
        readonly kind: "service-method" | "service-event";
        readonly contract: string;
        readonly operation: string;
      };
}

/** A consumer's declared use of a provider operation. */
export interface PluginAccessUse {
  readonly id: string;
  readonly reason: string;
  readonly optional?: boolean;
}

export interface PluginDeclarations {
  readonly provides?: {
    readonly access?: readonly PluginAccessDefinition[];
    readonly capabilities?: readonly import("./plugin-providers").PluginCapabilityDefinition[];
    readonly providers?: readonly import("./plugin-providers").PluginProviderContribution[];
    readonly permissions?: readonly PluginPermissionDefinition[];
    readonly commands?: readonly PluginCommandDeclaration[];
    readonly slots?: readonly PluginSlotDefinition[];
    readonly kinds?: readonly PluginKindDefinition[];
    readonly ui?: readonly {
      readonly id: string;
      readonly slot: string;
      readonly messagePresentation?: boolean;
      readonly contentDirective?: string;
      readonly sandboxDocuments?: boolean;
      readonly description?: string;
    }[];
  };
  readonly consumes?: {
    readonly access?: readonly PluginAccessUse[];
    readonly capabilities?: readonly (import("./plugin-providers").PluginCapabilityReference & {
      readonly reason: string;
    })[];
    readonly commands?: readonly {
      readonly id: string;
      readonly reason: string;
      readonly optional?: boolean;
    }[];
    readonly slots?: readonly PluginSlotContribution[];
  };
}

/** Shared by installation summaries and host registration, never by plugin handlers. */
export const FILE_PERMISSION_DEFINITIONS: readonly PluginPermissionDefinition[] =
  [
    {
      id: "yomni.fs.read",
      title: "读取文件",
      description: "读取批准的文件或目录",
      scope: "filesystem",
    },
    {
      id: "yomni.fs.write",
      title: "修改文件",
      description: "在批准范围创建、保存、重命名和删除",
      scope: "filesystem",
    },
  ];
export const FILE_COMMAND_DEFINITIONS: readonly PluginCommandDeclaration[] = [
  "read",
  "write",
].map((operation) => ({
  id: `yomni.fs.${operation}`,
  title: operation === "read" ? "读取文件" : "修改文件",
  visibility: "public" as const,
  readOnly: operation === "read",
  requiredPermissions: [`yomni.fs.${operation}` as PluginPermission],
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      operation: {
        type: "string",
        enum:
          operation === "read"
            ? [
                "read",
                "stat",
                "lstat",
                "readlink",
                "realpath",
                "list",
                "directory",
                "readVersion",
                "preview",
                "readChunk",
                "watch",
                "treeRevision",
                "snapshot",
              ]
            : [
                "save",
                "create",
                "mkdir",
                "rename",
                "remove",
                "writeVersion",
                "copyFile",
                "commit",
              ],
      },
      path: { type: "string", minLength: 1 },
      offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      length: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      target: { type: "string", minLength: 1 },
      content: { type: "string" },
      encoding: { type: "string", enum: ["utf8", "base64"] },
      maxBytes: {
        type: "integer",
        minimum: 1,
        maximum: Number.MAX_SAFE_INTEGER,
      },
      maxEntries: {
        type: "integer",
        minimum: 1,
        maximum: Number.MAX_SAFE_INTEGER,
      },
      expectedIdentity: { type: "string" },
      changes: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["path", "expectedVersion", "content"],
          properties: {
            path: { type: "string", minLength: 1 },
            expectedVersion: { type: ["string", "null"] },
            content: { type: "string" },
          },
        },
      },
      observed: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["path", "expectedVersion"],
          properties: {
            path: { type: "string", minLength: 1 },
            expectedVersion: { type: ["string", "null"] },
          },
        },
      },
      cursor: { type: "string" },
      expectedVersion: {},
    },
    required: ["path"],
  },
}));

export const CLIPBOARD_PERMISSION_DEFINITIONS: readonly PluginPermissionDefinition[] =
  [
    {
      id: "yomni.clipboard.write",
      title: "写入剪贴板",
      description: "将插件提供的文本复制到系统剪贴板，不读取剪贴板",
      scope: "global",
    },
  ];
export const CLIPBOARD_COMMAND_DEFINITIONS: readonly PluginCommandDeclaration[] =
  [
    {
      id: "yomni.clipboard.write",
      title: "复制文本",
      visibility: "public",
      readOnly: false,
      requiredPermissions: ["yomni.clipboard.write"],
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["text"],
        properties: { text: { type: "string" } },
      },
    },
  ];
