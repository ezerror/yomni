import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PluginSource } from "@yomni/plugin-host";
import type {
  PluginService,
  ServiceCallContext,
  PluginAccessDefinition,
  PluginPermissionDefinition,
  InteractionRecord,
} from "@yomni/contracts";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import {
  PLUGIN_CATALOG_CONTRACT,
  PLUGIN_CONFIGURATION_CONTRACT,
  PLUGIN_MANAGEMENT_CONTRACT,
  PLUGIN_ASSETS_CONTRACT,
  PLATFORM_INTERACTIONS_CONTRACT,
  PLATFORM_TASKS_CONTRACT,
  PLATFORM_TASKS_CATALOG_CONTRACT,
  PLUGIN_READ_PERMISSION as READ,
  PLUGIN_MANAGE_PERMISSION as MANAGE,
  PLATFORM_PRESENTATION_READ_PERMISSION as VIEW,
  PLATFORM_PRESENTATION_RESPOND_PERMISSION as RESPOND,
} from "@yomni/contracts/plugin-catalog";
import type { PluginService as DesktopPluginService } from "../plugins/plugin-service";
import type { PluginMarket } from "../plugins/plugin-market";
import type { PluginRevisionService } from "../plugins/plugin-revision-service";
import { EnableTickets } from "../plugins/enable-tickets";

export const PLUGIN_PLATFORM_OWNER = "yomni.plugins";
/** Local platform mechanisms. Only DTOs cross the public service boundary. */
export interface PluginPlatformPorts {
  readonly plugins: Pick<
    DesktopPluginService,
    | "providerCatalog"
    | "selectProvider"
    | "providerApprovals"
    | "revokeProviderApproval"
    | "fileAccessList"
    | "fileAccessAdd"
    | "fileAccessRemove"
    | "presentationCatalog"
    | "readCatalog"
    | "developmentCatalog"
    | "list"
    | "onUiChanged"
    | "uiList"
    | "slotCatalog"
    | "settingsList"
    | "commandList"
    | "translations"
    | "config"
    | "updateConfig"
    | "frontend"
    | "hostRenderer"
    | "hostRendererAsset"
    | "themeBackground"
    | "hostInjection"
    | "setEnabled"
    | "importDirectory"
    | "uninstall"
    | "reimportChangedId"
    | "taskSnapshots"
    | "taskResult"
    | "cancelTask"
    | "dismissTask"
  > &
    Partial<Pick<DesktopPluginService, "enableManifests">>;
  readonly market?: PluginMarket;
  readonly revisions?: PluginRevisionService;
  readonly pickDirectory?: () => Promise<string | null>;
  readonly pickPackage?: () => Promise<string | null>;
  readonly publicUi?: {
    list(): InteractionRecord[];
    respond(id: string, value: boolean | string | null): void;
    action(id: string, action: string): Promise<void>;
    subscribe(listener: () => void): () => void;
  };
  readonly subscribeTasks?: (listener: () => void) => () => void;
}
const id = z.string().min(1);
const empty = z.object({}).strict();
const identified = z.object({ id }).strict();
const owner = z.object({ owner: id }).strict();
const moduleInput = owner
  .extend({ frontend: id, settings: z.boolean().optional() })
  .strict();
const moduleAsset = moduleInput.extend({ path: z.string().min(1) }).strict();
const renderer = owner.extend({ name: id }).strict();
const rendererAsset = renderer.extend({ path: z.string().min(1) }).strict();
const change = identified
  .extend({ enabled: z.boolean(), token: z.string().uuid().optional() })
  .strict();
const selection = identified
  .extend({ digest: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
const token = z.object({ token: z.string().uuid() }).strict();
const pathInput = z.object({ path: z.string().min(1).optional() }).strict();
const permissions: PluginPermissionDefinition[] = [
  {
    id: READ,
    title: "Read plugin catalog",
    description:
      "Read installed plugin status, declarations and packaged frontend resources",
    scope: "global",
  },
  {
    id: VIEW,
    title: "Read platform interactions and tasks",
    description:
      "Display application dialogs, messages and background task state",
    scope: "global",
  },
  {
    id: RESPOND,
    title: "Respond to platform interactions and tasks",
    description:
      "Answer displayed dialogs, invoke message actions and control background tasks",
    scope: "global",
  },
];
const group = {
  id: "yomni.plugins",
  title: "Plugin platform",
  locales: { zh: { title: "插件平台" } },
};
type Definition = readonly [
  string,
  string,
  string,
  string,
  string,
  "read" | "write" | "execute",
];
const descriptions: Record<string, readonly Definition[]> = {
  catalog: [
    [
      "development",
      "Read plugin development catalog",
      "Read registered slots, service operations, events and permission declarations",
      "读取插件开发目录",
      "读取已注册插槽、服务操作、事件及权限声明",
      "read",
    ],
    [
      "select",
      "Read matching plugins",
      "Read plugin status by identifier or manifest declaration",
      "读取匹配的插件",
      "按标识或清单声明读取插件状态",
      "read",
    ],
    [
      "presentation",
      "Read plugin presentation data",
      "Read display names, declared tools and active user interfaces",
      "读取插件展示信息",
      "读取显示名称、工具声明和当前可用的界面入口",
      "read",
    ],
    [
      "slotCatalog",
      "Read contribution catalog",
      "Read active contributions for a declared kind",
      "读取贡献目录",
      "读取指定类型当前生效的贡献",
      "read",
    ],
    [
      "list",
      "Read plugin catalog",
      "Read installed plugin status and requirements",
      "读取插件目录",
      "读取已安装插件的状态和要求",
      "read",
    ],
    [
      "ui",
      "Read plugin UI contributions",
      "Read available plugin user interface slots",
      "读取插件界面贡献",
      "读取可用的插件界面插槽",
      "read",
    ],
    [
      "settings",
      "Read plugin settings pages",
      "Read available plugin settings page declarations",
      "读取插件设置页",
      "读取可用的插件设置页声明",
      "read",
    ],
    [
      "commands",
      "Read plugin commands",
      "Read available plugin command menu entries",
      "读取插件命令",
      "读取可用插件的命令菜单项",
      "read",
    ],
    [
      "translations",
      "Read plugin translations",
      "Read active plugin translation contributions",
      "读取插件翻译",
      "读取已启用插件的翻译贡献",
      "read",
    ],
  ],
  configuration: [
    [
      "read",
      "Read plugin configuration",
      "Read non-secret plugin settings and inherited values",
      "读取插件配置",
      "读取非敏感插件设置及继承值",
      "read",
    ],
    [
      "save",
      "Save plugin configuration",
      "Persist explicit plugin configuration overrides",
      "保存插件配置",
      "保存明确指定的插件配置覆盖值",
      "write",
    ],
  ],
  assets: [
    [
      "frontendModule",
      "Read frontend module description",
      "Read a declared packaged frontend entry",
      "读取前端模块声明",
      "读取已声明的打包前端入口",
      "read",
    ],
    [
      "frontendAsset",
      "Read packaged frontend asset",
      "Read an asset from the declared frontend package",
      "读取前端资源",
      "读取已声明前端包中的资源",
      "read",
    ],
    [
      "hostRenderer",
      "Read host renderer module",
      "Read an approved packaged host renderer module",
      "读取宿主渲染模块",
      "读取已批准的打包宿主渲染模块",
      "read",
    ],
    [
      "hostRendererAsset",
      "Read host renderer asset",
      "Read an asset from an approved renderer package",
      "读取宿主渲染资源",
      "读取已批准渲染包中的资源",
      "read",
    ],
    [
      "themeBackground",
      "Read theme background",
      "Read a packaged theme background image",
      "读取主题背景",
      "读取打包的主题背景图",
      "read",
    ],
    [
      "hostInjection",
      "Read approved host injection",
      "Read approved packaged scripts and styles",
      "读取已批准界面注入",
      "读取已批准的打包脚本和样式",
      "read",
    ],
  ],
  interactions: [
    [
      "list",
      "Read displayed interactions",
      "Read messages and dialogs for the invoking native window",
      "读取当前交互",
      "读取调用方原生窗口中的消息和对话框",
      "read",
    ],
    [
      "respond",
      "Answer a dialog",
      "Submit a user answer to a displayed dialog",
      "回答对话框",
      "向已展示的对话框提交用户回答",
      "write",
    ],
    [
      "action",
      "Invoke a message action",
      "Run an existing displayed message action",
      "执行消息动作",
      "执行已展示消息中的现有动作",
      "execute",
    ],
  ],
  tasks: [
    [
      "list",
      "Read background tasks",
      "Read the existing application task snapshots",
      "读取后台任务",
      "读取现有应用任务快照",
      "read",
    ],
    [
      "result",
      "Read a task result",
      "Wait for and read an existing background task result",
      "读取任务结果",
      "等待并读取现有后台任务结果",
      "read",
    ],
    [
      "cancel",
      "Cancel a background task",
      "Request cancellation of an existing background task",
      "取消后台任务",
      "请求取消现有后台任务",
      "write",
    ],
    [
      "dismiss",
      "Dismiss a completed task",
      "Remove a completed task from the task presentation",
      "清除已完成任务",
      "从任务展示中移除已完成任务",
      "write",
    ],
  ],
  management: [],
};
const managementLabels: readonly (readonly [string, string, string])[] = [
  ["prepareEnable", "Review plugin activation", "审查插件启用"],
  ["setEnabled", "Change plugin activation", "更改插件启用状态"],
  ["importDirectory", "Import a plugin directory", "导入插件目录"],
  ["remove", "Remove a plugin", "移除插件"],
  [
    "reimportChangedId",
    "Reimport a renamed plugin",
    "重新导入标识已更改的插件",
  ],
  ["marketSnapshot", "Read plugin market", "读取插件市场"],
  ["installationProgress", "Read installation progress", "读取安装进度"],
  ["packagePreparation", "Read package preparation", "读取包准备状态"],
  ["cancelPackagePreparation", "Cancel package preparation", "取消包准备"],
  ["configureMarket", "Configure plugin market", "配置插件市场"],
  ["addPackage", "Add a plugin package", "添加插件包"],
  ["planInstall", "Review package installation", "审查包安装"],
  ["confirmInstall", "Confirm package installation", "确认包安装"],
  ["discardInstallPlan", "Discard an installation plan", "放弃安装计划"],
  ["checkUpdates", "Check plugin updates", "检查插件更新"],
  ["cancelPending", "Cancel pending plugin updates", "取消待处理插件更新"],
  ["applyPendingNow", "Apply pending plugin updates", "应用待处理插件更新"],
  ["importPackage", "Import a plugin archive", "导入插件压缩包"],
  ["rollback", "Restore a plugin package version", "恢复插件包版本"],
  ["versions", "Read package versions", "读取包版本"],
  ["prepareRevision", "Prepare a plugin revision", "准备插件修订版"],
  ["revisions", "Read plugin revisions", "读取插件修订版"],
  ["installRevision", "Install a plugin revision", "安装插件修订版"],
  ["readRevision", "Read plugin revision sources", "读取插件修订源码"],
  [
    "deployRevision",
    "Install and enable a plugin revision",
    "安装并启用插件修订版",
  ],
  ["replaceRevision", "Replace a plugin revision", "替换插件修订版"],
  ["previewRevision", "Preview a plugin revision", "预览插件修订版"],
  ["revisionPreviews", "Read revision previews", "读取修订版预览"],
];
const readManagement = new Set([
  "marketSnapshot",
  "installationProgress",
  "packagePreparation",
  "versions",
  "revisions",
  "readRevision",
  "revisionPreviews",
]);
descriptions.management = managementLabels.map(([operation, title, zh]) => [
  operation,
  title,
  `${title} using the existing plugin installation workflow`,
  zh,
  `使用现有插件安装流程${zh}`,
  readManagement.has(operation) ? "read" : "write",
]);
descriptions.catalog = [
  ...descriptions.catalog!,
  [
    "defaultProviders",
    "Read capability providers",
    "Read available provider choices and current selections",
    "读取能力提供方",
    "读取可用提供方和当前选择",
    "read",
  ],
  [
    "providerApprovals",
    "Read provider approvals",
    "Read saved user approvals for the current scope",
    "读取提供方批准",
    "读取当前范围保存的用户批准",
    "read",
  ],
  [
    "fileAccessList",
    "Read plugin file access",
    "Read existing directory grants for the current scope",
    "读取插件文件授权",
    "读取当前范围已有的目录授权",
    "read",
  ],
];
descriptions.management = [
  ...descriptions.management!,
  [
    "setDefaultProvider",
    "Choose a default provider",
    "Save an available capability provider selection",
    "选择默认提供方",
    "保存可用能力提供方选择",
    "write",
  ],
  [
    "revokeProviderApproval",
    "Revoke a provider approval",
    "Remove a saved provider delegation approval",
    "撤销提供方批准",
    "移除保存的提供方委派批准",
    "write",
  ],
  [
    "chooseFileAccess",
    "Authorize a plugin directory",
    "Select a directory and grant the existing declared file permission",
    "授权插件目录",
    "选择目录并授予现有已声明的文件权限",
    "write",
  ],
  [
    "removeFileAccess",
    "Remove a directory grant",
    "Remove an existing plugin file access grant",
    "移除目录授权",
    "移除现有插件文件访问授权",
    "write",
  ],
];
const contracts = {
  catalog: PLUGIN_CATALOG_CONTRACT,
  configuration: PLUGIN_CONFIGURATION_CONTRACT,
  management: PLUGIN_MANAGEMENT_CONTRACT,
  assets: PLUGIN_ASSETS_CONTRACT,
  interactions: PLATFORM_INTERACTIONS_CONTRACT,
  tasks: PLATFORM_TASKS_CONTRACT,
  "task-catalog": PLATFORM_TASKS_CATALOG_CONTRACT,
};
descriptions["task-catalog"] = [
  [
    "list",
    "Read task catalog",
    "Read task progress and terminal status without changing task state",
    "读取任务目录",
    "读取任务进度和终态，不修改任务状态",
    "read",
  ],
  [
    "listForRun",
    "Read run task status",
    "Read session tasks launched by a particular run",
    "读取轮次的任务状态",
    "读取指定轮次启动的会话任务",
    "read",
  ],
];
const access: PluginAccessDefinition[] = Object.entries(descriptions).flatMap(
  ([key, entries]) =>
    entries.map(
      ([operation, title, description, zh, zhDescription, effect]) => ({
        id: `${PLUGIN_PLATFORM_OWNER}.${key}.${operation.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
        group,
        title,
        description,
        locales: { zh: { title: zh, description: zhDescription } },
        effect,
        scope: "global",
        target: {
          kind: "service-method",
          contract: contracts[key as keyof typeof contracts].contract,
          operation,
        },
      }),
    ),
);
for (const key of ["catalog", "interactions", "tasks", "task-catalog"] as const)
  access.push({
    id: `${PLUGIN_PLATFORM_OWNER}.${key}.changed`,
    group,
    title: "Observe platform changes",
    description: "Receive changes to the corresponding platform presentation",
    locales: {
      zh: { title: "订阅平台变化", description: "接收对应平台展示状态的变化" },
    },
    effect: "observe",
    scope: "global",
    target: {
      kind: "service-event",
      contract: contracts[key].contract,
      operation: "changed",
    },
  });
for (const permission of permissions)
  access.push({
    id: `${PLUGIN_PLATFORM_OWNER}.permissions.${permission.id.replaceAll(".", "-")}`,
    group,
    title: permission.title,
    description: permission.description,
    locales: {
      zh: {
        title:
          permission.id === READ
            ? "读取插件目录"
            : permission.id === VIEW
              ? "读取平台交互和任务"
              : "响应平台交互和任务",
        description:
          permission.id === READ
            ? "读取插件状态、声明和打包界面资源"
            : permission.id === VIEW
              ? "展示应用对话框、消息和后台任务状态"
              : "回答已展示的对话框、执行消息动作并控制后台任务",
      },
    },
    effect: permission.id === RESPOND ? "write" : "read",
    scope: "global",
    target: { kind: "permission", id: permission.id },
  });

/** Public plugin management is a normal declared service provider over the existing platform. */
export function pluginPlatformSource(ports: PluginPlatformPorts): PluginSource {
  let plugins: PluginPlatformPorts["plugins"];
  const tickets = new EnableTickets();
  const activations = new WeakMap<AbortSignal, string>();
  const identity = (context: ServiceCallContext) => {
    const signal = context.ownerSignal ?? context.callerAuthority?.signal;
    if (!signal)
      throw new Error("Plugin management requires an active declared caller");
    let value = activations.get(signal);
    if (!value) {
      value = randomUUID();
      activations.set(signal, value);
    }
    return [context.caller, value];
  };
  const binding = (
    value: z.infer<typeof change>,
    context: ServiceCallContext,
    item: ReturnType<typeof plugins.list>["plugins"][number],
  ) =>
    JSON.stringify([
      identity(context),
      value.id,
      value.enabled,
      item.manifest,
      item.package?.digest,
      item.manifest.bundle
        ? reviewMembers(item).map((manifest) => [
            manifest,
            plugins
              .list(null)
              .plugins.find((entry) => entry.manifest.id === manifest.id)
              ?.package?.digest,
          ])
        : null,
    ]);
  const reviewMembers = (
    item: ReturnType<typeof plugins.list>["plugins"][number],
  ) => {
    if (!item.manifest.bundle) return [item.manifest];
    if (!plugins.enableManifests)
      throw new Error("Bundle management unavailable");
    return plugins.enableManifests(item.manifest.id);
  };
  const resolveChange = (raw: unknown) => {
    const value = change.parse(raw);
    const item = plugins
      .list(null)
      .plugins.find((entry) => entry.manifest.id === value.id);
    if (!item) throw new Error("Plugin not found; refresh the plugin catalog");
    return { value, item };
  };
  const market = () => {
    if (!ports.market) throw new Error("Plugin market unavailable");
    return ports.market;
  };
  const revisions = () => {
    if (!ports.revisions) throw new Error("Plugin revisions unavailable");
    return ports.revisions;
  };
  const publicUi = () => {
    if (!ports.publicUi)
      throw new Error(
        "Open an application window to use platform interactions",
      );
    return ports.publicUi;
  };
  const method = (
    permission: string,
    call: (
      input: unknown,
      context: ServiceCallContext,
    ) => unknown | Promise<unknown>,
    readOnly = false,
  ): NonNullable<PluginService["methods"]>[string] => ({
    requiredPermissions: [permission],

    async call(input, context) {
      assertServiceCallPermissions(context, [permission], { readOnly });
      return call(input, context);
    },
  });
  const read = (
    call: (
      input: unknown,
      context: ServiceCallContext,
    ) => unknown | Promise<unknown>,
  ) => method(READ, call, true);
  return {
    manifest: {
      id: PLUGIN_PLATFORM_OWNER,
      name: "Plugin platform",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      category: "system",
      permissions: [READ, MANAGE, VIEW, RESPOND],
      contributions: ["services", "permissions"],
      provides: Object.fromEntries(
        Object.entries(contracts).map(([key, contract]) => [
          `${PLUGIN_PLATFORM_OWNER}.${key}`,
          contract,
        ]),
      ),
      declarations: { provides: { permissions, access } },
    },
    async load() {
      plugins = ports.plugins;
      return {
        async activate() {
          return {
            permissions,
            services: {
              [`${PLUGIN_PLATFORM_OWNER}.catalog`]: {
                ...PLUGIN_CATALOG_CONTRACT,
                methods: {
                  development: read((raw, context) => {
                    empty.parse(raw);
                    return plugins.developmentCatalog(context.projectId ?? "");
                  }),
                  defaultProviders: read((raw, context) => {
                    empty.parse(raw);
                    return plugins.providerCatalog(context);
                  }),
                  providerApprovals: read((raw, context) => {
                    empty.parse(raw);
                    return plugins.providerApprovals(context.projectId ?? "");
                  }),
                  fileAccessList: read((raw, context) =>
                    plugins.fileAccessList(
                      owner.parse(raw).owner,
                      context.projectId ?? "",
                    ),
                  ),
                  list: read((raw, context) => {
                    const input = z
                      .object({ refresh: z.boolean().optional() })
                      .strict()
                      .parse(raw);
                    return plugins.readCatalog(
                      context.projectId ?? "",
                      context.sessionId,
                      input.refresh,
                    );
                  }),
                  select: read(async (raw, context) => {
                    const selection = z.union([
                      z.object({ id }).strict(),
                      z.object({ declares: z.enum(["theme", "hostInjection"]) }).strict(),
                    ]).parse(raw);
                    const { plugins: matches } = await plugins.readCatalog(
                      context.projectId ?? "",
                      context.sessionId,
                      false,
                      selection,
                    );
                    return { plugins: matches };
                  }),
                  presentation: read((raw, context) => {
                    empty.parse(raw);
                    return plugins.presentationCatalog(context.projectId);
                  }),
                  slotCatalog: read((raw, context) => {
                    const ref = z
                      .object({ id, version: z.number().int().positive() })
                      .strict();
                    const target = z
                      .union([
                        z.object({ kind: ref }).strict(),
                        z
                          .object({
                            slot: id,
                            version: z.number().int().positive(),
                          })
                          .strict(),
                      ])
                      .parse(raw);
                    return plugins.slotCatalog(
                      "kind" in target ? target.kind : target,
                      context.projectId,
                    );
                  }),
                  ui: read((raw, context) => {
                    empty.parse(raw);
                    return plugins.uiList(
                      context.projectId ?? "",
                      context.sessionId,
                    );
                  }),
                  settings: read((raw, context) => {
                    empty.parse(raw);
                    return plugins.settingsList(
                      context.projectId ?? null,
                      context.sessionId,
                    );
                  }),
                  commands: read((raw, context) => {
                    empty.parse(raw);
                    return plugins.commandList(
                      context.projectId ?? "",
                      context.sessionId,
                    );
                  }),
                  translations: read((raw) => {
                    empty.parse(raw);
                    return plugins.translations();
                  }),
                },
                events: {
                  changed: {
                    requiredPermissions: [READ],
                    subscribe: (emit) => plugins.onUiChanged(emit),
                  },
                },
              },
              [`${PLUGIN_PLATFORM_OWNER}.configuration`]: {
                ...PLUGIN_CONFIGURATION_CONTRACT,
                methods: {
                  read: read((raw) =>
                    plugins.config.fresh(identified.parse(raw).id),
                  ),
                  save: method(MANAGE, (raw) =>
                    plugins.updateConfig(
                      identified
                        .extend({
                          revision: z.number().int().nonnegative(),
                          overrides: z.record(
                            z.union([
                              z.string(),
                              z.boolean(),
                              z.number().finite(),
                            ]),
                          ),
                        })
                        .strict()
                        .parse(raw),
                    ),
                  ),
                },
              },
              [`${PLUGIN_PLATFORM_OWNER}.assets`]: {
                ...PLUGIN_ASSETS_CONTRACT,
                methods: {
                  frontendModule: read((raw, context) => {
                    const input = moduleInput.parse(raw);
                    const value = plugins.frontend(
                      input.owner,
                      context.projectId ?? "",
                      input.frontend,
                      input.settings,
                    );
                    return {
                      owner: input.owner,
                      frontend: input.frontend,
                      entry: value.entry,
                      ...(value.scopeKey ? { scopeKey: value.scopeKey } : {}),
                    };
                  }),
                  frontendAsset: read((raw, context) => {
                    const input = moduleAsset.parse(raw);
                    return plugins
                      .frontend(
                        input.owner,
                        context.projectId ?? "",
                        input.frontend,
                        input.settings,
                      )
                      .read(input.path);
                  }),
                  hostRenderer: read((raw, context) => {
                    const input = renderer.parse(raw);
                    return plugins.hostRenderer(
                      input.owner,
                      context.projectId ?? "",
                      input.name,
                    );
                  }),
                  hostRendererAsset: read((raw, context) => {
                    const input = rendererAsset.parse(raw);
                    return plugins.hostRendererAsset(
                      input.owner,
                      context.projectId ?? "",
                      input.name,
                      input.path,
                    );
                  }),
                  themeBackground: read((raw, context) =>
                    plugins.themeBackground(
                      owner.parse(raw).owner,
                      context.projectId ?? "",
                    ),
                  ),
                  hostInjection: read((raw, context) =>
                    plugins.hostInjection(
                      owner.parse(raw).owner,
                      context.projectId ?? "",
                    ),
                  ),
                },
              },
              [`${PLUGIN_PLATFORM_OWNER}.management`]: {
                ...PLUGIN_MANAGEMENT_CONTRACT,
                methods: {
                  setDefaultProvider: method(MANAGE, (raw, context) => {
                    const input = z
                      .object({
                        capability: id,
                        version: z.number().int().positive(),
                        provider: id.optional(),
                      })
                      .strict()
                      .parse(raw);
                    return plugins.selectProvider(
                      input.capability,
                      input.version,
                      input.provider,
                      context,
                    );
                  }),
                  revokeProviderApproval: method(MANAGE, (raw, context) =>
                    plugins.revokeProviderApproval(
                      identified.parse(raw).id,
                      context.projectId ?? "",
                    ),
                  ),
                  chooseFileAccess: method(MANAGE, async (raw, context) => {
                    const input = owner
                      .extend({ write: z.boolean() })
                      .strict()
                      .parse(raw);
                    const path = await ports.pickDirectory?.();
                    if (path)
                      await plugins.fileAccessAdd(
                        input.owner,
                        context.projectId ?? "",
                        path,
                        input.write,
                      );
                  }),
                  removeFileAccess: method(MANAGE, (raw) => {
                    const input = owner.extend({ id }).strict().parse(raw);
                    return plugins.fileAccessRemove(input.owner, input.id);
                  }),
                  prepareEnable: method(
                    MANAGE,
                    (raw, context) => {
                      const { value, item } = resolveChange(raw);
                      return {
                        token: tickets.issue(binding(value, context, item)),
                        manifest: item.manifest,
                        ...(item.manifest.bundle
                          ? {
                              members: reviewMembers(item),
                              reviewRequired: reviewMembers(item).some(
                                (manifest) =>
                                  !plugins
                                    .list(null)
                                    .plugins.find(
                                      (entry) =>
                                        entry.manifest.id === manifest.id,
                                    )?.granted,
                              ),
                            }
                          : {}),
                      };
                    },
                    true,
                  ),
                  setEnabled: method(MANAGE, async (raw, context) => {
                    const { value, item } = resolveChange(raw);
                    if (
                      value.enabled &&
                      item.manifest.kind !== "skill" &&
                      reviewMembers(item).some(
                        (manifest) =>
                          !plugins
                            .list(null)
                            .plugins.find(
                              (entry) => entry.manifest.id === manifest.id,
                            )?.granted,
                      )
                    )
                      tickets.consume(
                        value.token,
                        binding(value, context, item),
                      );
                    await plugins.setEnabled(
                      value.id,
                      value.enabled,
                      undefined,
                      context.signal,
                    );
                  }),
                  importDirectory: method(MANAGE, async (raw, context) => {
                    const input = pathInput.parse(raw);
                    const path = input.path ?? (await ports.pickDirectory?.());
                    if (path)
                      await plugins.importDirectory(
                        path,
                        "plugin",
                        undefined,
                        context.signal,
                      );
                  }),
                  remove: method(MANAGE, async (raw) => {
                    const { id, clearData } = identified
                      .extend({ clearData: z.boolean().optional() })
                      .strict()
                      .parse(raw);
                    await plugins.uninstall(id, {
                      clearData: clearData ?? false,
                    });
                    await ports.market?.forgetPackage(id);
                  }),
                  reimportChangedId: method(MANAGE, (raw) =>
                    plugins.reimportChangedId(identified.parse(raw).id),
                  ),
                  marketSnapshot: method(
                    MANAGE,
                    (raw) =>
                      market().snapshot(
                        z
                          .object({ refresh: z.boolean().optional() })
                          .strict()
                          .parse(raw).refresh,
                      ),
                    true,
                  ),
                  installationProgress: method(
                    MANAGE,
                    (raw) => {
                      empty.parse(raw);
                      return market().installationProgress();
                    },
                    true,
                  ),
                  packagePreparation: method(
                    MANAGE,
                    (raw) => {
                      empty.parse(raw);
                      return market().packagePreparation();
                    },
                    true,
                  ),
                  cancelPackagePreparation: method(MANAGE, (raw) => {
                    empty.parse(raw);
                    return market().cancelPackagePreparation();
                  }),
                  configureMarket: method(MANAGE, (raw) =>
                    market().configure(
                      z
                        .object({
                          registry: z.string().url(),
                          packages: z.array(z.string()),
                          autoUpdate: z.boolean().optional(),
                        })
                        .strict()
                        .parse(raw),
                    ),
                  ),
                  addPackage: method(MANAGE, (raw) =>
                    market().addPackage(
                      z
                        .object({ selector: z.string().min(1) })
                        .strict()
                        .parse(raw).selector,
                    ),
                  ),
                  planInstall: method(MANAGE, (raw) => {
                    const input = selection.parse(raw);
                    return market().planInstall(input.id, input.digest);
                  }),
                  confirmInstall: method(MANAGE, (raw) =>
                    market().confirmInstall(token.parse(raw).token),
                  ),
                  discardInstallPlan: method(MANAGE, (raw) =>
                    market().discardInstallPlan(token.parse(raw).token),
                  ),
                  checkUpdates: method(MANAGE, (raw) => {
                    empty.parse(raw);
                    return market().checkUpdates();
                  }),
                  cancelPending: method(MANAGE, (raw) => {
                    empty.parse(raw);
                    return market().cancelPending();
                  }),
                  applyPendingNow: method(MANAGE, (raw) => {
                    empty.parse(raw);
                    return market().applyPendingNow();
                  }),
                  importPackage: method(MANAGE, async (raw) => {
                    const input = pathInput.parse(raw);
                    const path = input.path ?? (await ports.pickPackage?.());
                    if (path) return market().importFile(path);
                  }),
                  rollback: method(MANAGE, (raw) => {
                    const input = selection.parse(raw);
                    return market().rollback(input.id, input.digest);
                  }),
                  versions: method(
                    MANAGE,
                    (raw) => market().versions(identified.parse(raw).id),
                    true,
                  ),
                  prepareRevision: method(MANAGE, (raw) => {
                    const input = z
                      .object({
                        sources: z.record(z.string()),
                        parent: z.string().uuid().optional(),
                      })
                      .strict()
                      .parse(raw);
                    return revisions().prepare({
                      sources: input.sources,
                      ...(input.parent ? { parent: input.parent } : {}),
                    });
                  }),
                  revisions: method(
                    MANAGE,
                    (raw) => revisions().list(identified.parse(raw).id),
                    true,
                  ),
                  installRevision: method(MANAGE, (raw, context) =>
                    revisions().install(
                      identified.parse(raw).id,
                      context.signal,
                    ),
                  ),
                  readRevision: method(
                    MANAGE,
                    (raw) => revisions().read(identified.parse(raw).id),
                    true,
                  ),
                  deployRevision: {
                    ...method(MANAGE, (raw, context) => {
                      const input = identified
                        .extend({ open: z.boolean().optional() })
                        .strict()
                        .parse(raw);
                      return revisions().deploy(
                        input.id,
                        {
                          sessionId: context.sessionId ?? "",
                          runId: "",
                          ...(context.projectId
                            ? { projectId: context.projectId }
                            : {}),
                          signal: context.signal,
                        },
                        input.open,
                      );
                    }),
                    timeoutMs: 0,
                  },
                  replaceRevision: method(MANAGE, (raw, context) =>
                    revisions().replace(
                      identified.parse(raw).id,
                      context.signal,
                    ),
                  ),
                  previewRevision: method(MANAGE, (raw, context) =>
                    revisions().preview(
                      identified.parse(raw).id,
                      context.signal,
                    ),
                  ),
                  revisionPreviews: method(
                    MANAGE,
                    (raw) => revisions().previews(identified.parse(raw).id),
                    true,
                  ),
                },
              },
              [`${PLUGIN_PLATFORM_OWNER}.interactions`]: {
                ...PLATFORM_INTERACTIONS_CONTRACT,
                methods: {
                  list: method(
                    VIEW,
                    (raw) => {
                      empty.parse(raw);
                      return publicUi().list();
                    },
                    true,
                  ),
                  respond: method(RESPOND, (raw) => {
                    const input = z
                      .object({
                        id,
                        value: z.union([z.boolean(), z.string(), z.null()]),
                      })
                      .strict()
                      .parse(raw);
                    publicUi().respond(input.id, input.value);
                  }),
                  action: method(RESPOND, (raw) => {
                    const input = z
                      .object({ id, action: id })
                      .strict()
                      .parse(raw);
                    return publicUi().action(input.id, input.action);
                  }),
                },
                events: {
                  changed: {
                    requiredPermissions: [VIEW],
                    subscribe: (emit) => publicUi().subscribe(() => emit(null)),
                  },
                },
              },
              [`${PLUGIN_PLATFORM_OWNER}.task-catalog`]: {
                ...PLATFORM_TASKS_CATALOG_CONTRACT,
                methods: {
                  list: method(
                    VIEW,
                    (raw) => {
                      empty.parse(raw);
                      return plugins.taskSnapshots();
                    },
                    true,
                  ),
                  listForRun: method(VIEW, (raw, context) => {
                    const { runId } = z.object({ runId: id }).strict().parse(raw);
                    if (!context.sessionId) throw new Error("Choose a conversation to read run tasks");
                    return plugins.taskSnapshots().filter(({ scope, binding }) =>
                      scope === "session" && binding.sessionId === context.sessionId &&
                      binding.projectId === context.projectId && binding.runId === runId,
                    ).map(({ id, status }) => ({ id, status }));
                  }, true),
                },
                events: {
                  changed: {
                    requiredPermissions: [VIEW],
                    subscribe: (emit) =>
                      ports.subscribeTasks?.(() => emit(null)) ?? (() => {}),
                  },
                },
              },
              [`${PLUGIN_PLATFORM_OWNER}.tasks`]: {
                ...PLATFORM_TASKS_CONTRACT,
                methods: {
                  list: method(
                    VIEW,
                    (raw) => {
                      empty.parse(raw);
                      return plugins.taskSnapshots();
                    },
                    true,
                  ),
                  result: method(
                    VIEW,
                    (raw) => plugins.taskResult(identified.parse(raw).id),
                    true,
                  ),
                  cancel: method(RESPOND, (raw) => {
                    plugins.cancelTask(identified.parse(raw).id);
                  }),
                  dismiss: method(RESPOND, (raw) => {
                    plugins.dismissTask(identified.parse(raw).id);
                  }),
                },
                events: {
                  changed: {
                    requiredPermissions: [VIEW],
                    subscribe: (emit) =>
                      ports.subscribeTasks?.(() => emit(null)) ?? (() => {}),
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
