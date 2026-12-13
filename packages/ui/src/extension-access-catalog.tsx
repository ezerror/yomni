"use client";
import { useId, useState } from "react";
import { ExtensionAccessDetail } from "./extension-access-detail.js";
import { Search } from "./icons.js";
import { Button, Input } from "./primitives.js";
import { cx, useUi } from "./provider.js";
import { SettingsDisclosure } from "./settings.js";
import type {
  PluginServiceConnection,
  PluginServiceConnectionState,
} from "@yomni/contracts";

export type ExtensionAccessEffect =
  | "read"
  | "write"
  | "observe"
  | "external"
  | "execute"
  | "unspecified";

export type ExtensionAccessState =
  | "not-requested"
  | "review"
  | "inactive"
  | "provider-inactive"
  | "provider-missing"
  | "provider-ready"
  | "binding-required"
  | "connection-unknown"
  | "active";

/** Presentation data only. The caller resolves declarations and runtime state. */
export interface ExtensionAccessRow {
  readonly connection?: PluginServiceConnection | undefined;
  readonly optional?: boolean | undefined;
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly group: { readonly id: string; readonly title: string };
  readonly tags: readonly { readonly id: string; readonly title: string }[];
  readonly effect: ExtensionAccessEffect;
  readonly effects?: readonly ExtensionAccessEffect[] | undefined;
  readonly state: ExtensionAccessState;
  readonly providerId?: string | undefined;
  readonly providerName: string;
  readonly reason?: string | undefined;
  readonly scope?:
    | "filesystem"
    | "project"
    | "conversation"
    | "global"
    | undefined;
  readonly commandVisibility?: "public" | "private" | undefined;
  readonly technicalTarget?: string | undefined;
  readonly operationTarget?: string | undefined;
  readonly declaredBy?: readonly string[] | undefined;
  readonly serviceClients?: readonly string[] | undefined;
  readonly parameters?: readonly string[] | undefined;
}

export interface ExtensionAccessCatalogProps {
  requested: readonly ExtensionAccessRow[];
  catalog: readonly ExtensionAccessRow[];
  provided: readonly ExtensionAccessRow[];
  locale?: string | undefined;
  compact?: boolean | undefined;
  view?: "standard" | "detail" | undefined;
  reviewContext?: "installed" | "install" | undefined;
  className?: string | undefined;
}

const effects = ["read", "write", "observe", "external", "execute"] as const;
const english = {
  title: "Data and operations",
  all: "All",
  allOperations: "All capabilities",
  thisPlugin: "This plugin",
  requested: "Used by this plugin",
  provided: "Provided by this plugin",
  catalog: "Available capabilities",
  search: "Search capabilities",
  operationType: "Operation type",
  empty: "No matching capabilities.",
  details: "Developer details",
  parameters: "Parameters",
  purpose: "Request purpose",
  internal: "Plugin internal command",
  approvedPaths: "Approved paths",
  effect: {
    read: "Read",
    write: "Write",
    observe: "Subscribe",
    external: "External access",
    execute: "Execute",
    unspecified: "Declaration incomplete",
  },
  scope: {
    filesystem: "File area",
    project: "Project",
    conversation: "Conversation",
    global: "App",
  },
  state: {
    "not-requested": "Not requested",
    review: "Pending approval",
    inactive: "Disabled",
    "provider-inactive": "Provider disabled",
    "provider-missing": "No compatible provider",
    "provider-ready": "Provider enabled",
    "binding-required": "Provider not determined",
    "connection-unknown": "Connection status unavailable",
    active: "Enabled",
  },
  preInstall: "Pre-install declaration",
  optional: "Optional",
  connection: {
    connected: "Connected",
    "binding-missing": "Not connected",
    "binding-ambiguous": "Choose a provider",
    "provider-missing": "Provider missing",
    "provider-disabled": "Provider disabled",
    "provider-unapproved": "Provider needs approval",
    "provider-error": "Provider failed to start",
    "provider-deferred": "Starts when used",
    "provider-unavailable": "Provider unavailable",
    "service-missing": "Service unavailable",
    "contract-mismatch": "Service does not match",
    "version-mismatch": "Version mismatch",
    "transport-mismatch": "Connection types do not match",
    "permission-denied": "Required permission missing",
    "consumer-inactive": "Plugin not active",
    "consumer-unavailable": "Plugin unavailable",
    "restart-required": "Reconnect plugin",
    "selection-expired": "Repeat operation",
  } satisfies Record<PluginServiceConnectionState, string>,
};
export type ExtensionAccessLabels = typeof english;
const chinese: typeof english = {
  title: "数据与操作能力",
  all: "全部",
  allOperations: "全部能力",
  thisPlugin: "本插件",
  requested: "本插件使用的能力",
  provided: "本插件提供的能力",
  catalog: "可用能力目录",
  search: "搜索能力",
  operationType: "操作类型",
  empty: "没有符合条件的能力。",
  details: "开发者信息",
  parameters: "参数",
  purpose: "申请用途",
  internal: "插件内部命令",
  approvedPaths: "已批准路径",
  effect: {
    read: "读取",
    write: "写入",
    observe: "订阅",
    external: "外部访问",
    execute: "执行",
    unspecified: "声明待补充",
  },
  scope: {
    filesystem: "文件范围",
    project: "项目",
    conversation: "会话",
    global: "应用",
  },
  state: {
    "not-requested": "未申请",
    review: "待确认",
    inactive: "未启用",
    "provider-inactive": "提供者未启用",
    "provider-missing": "无兼容提供者",
    "provider-ready": "提供者已启用",
    "binding-required": "提供者未确定",
    "connection-unknown": "连接状态暂不可用",
    active: "已启用",
  },
  preInstall: "安装前声明",
  optional: "可选",
  connection: {
    connected: "已连接",
    "binding-missing": "尚未连接",
    "binding-ambiguous": "需要选择提供方",
    "provider-missing": "提供方缺失",
    "provider-disabled": "提供方未启用",
    "provider-unapproved": "提供方待确认",
    "provider-error": "提供方启动失败",
    "provider-deferred": "使用时启动",
    "provider-unavailable": "提供方暂不可用",
    "service-missing": "服务不可用",
    "contract-mismatch": "服务不匹配",
    "version-mismatch": "版本不匹配",
    "transport-mismatch": "连接方式不匹配",
    "permission-denied": "缺少所需权限",
    "consumer-inactive": "本插件未运行",
    "consumer-unavailable": "本插件暂不可用",
    "restart-required": "需要重新连接插件",
    "selection-expired": "请重新执行操作",
  },
};

function connectionHelp(
  connection: PluginServiceConnection,
  zh: boolean,
): string | undefined {
  if (connection.restartRequired || connection.state === "restart-required")
    return zh
      ? "停用后重新启用本插件，以应用连接变更。"
      : "Disable and enable this plugin to apply the connection change.";
  const help: Partial<
    Record<PluginServiceConnectionState, readonly [string, string]>
  > = {
    "selection-expired": [
      "The provider restarted. Repeat the operation to use its current connection.",
      "提供方已重启，请重新执行操作以使用当前连接。",
    ],
    "binding-missing": [
      "Configure a provider for this service.",
      "请为此服务选择提供方。",
    ],
    "binding-ambiguous": [
      "Several enabled providers match. Choose one in the composition configuration.",
      "有多个已启用的兼容提供方，请在组合配置中指定一个。",
    ],
    "provider-missing": [
      "Install a provider for this service, or update the selected connection.",
      "请安装此服务的提供方，或更改当前连接。",
    ],
    "provider-disabled": [
      "Enable the provider in this scope to use this connection.",
      "请在当前范围启用提供方以使用此连接。",
    ],
    "provider-unapproved": [
      "Review and approve the provider's requested access.",
      "请审阅并确认提供方申请的权限。",
    ],
    "provider-error": [
      "Check the provider's status and enable it again.",
      "请检查提供方的状态，再重新启用。",
    ],
    "provider-unavailable": [
      "Check the provider's dependencies and availability in this scope.",
      "请检查提供方的依赖及其在当前范围的可用状态。",
    ],
    "service-missing": [
      "The selected provider does not offer this service. Update or choose a compatible provider.",
      "当前提供方未提供此服务，请更新或选择兼容的提供方。",
    ],
    "contract-mismatch": [
      "The selected service does not match this plugin's request. Choose a compatible service.",
      "所选服务与本插件需要的服务不同，请选择兼容服务。",
    ],
    "transport-mismatch": [
      "The plugins use different connection types. Update them to compatible versions.",
      "两个插件使用的连接方式不同，请更新为兼容版本。",
    ],
    "permission-denied": [
      "This plugin has not declared the permissions required by the selected service. Update the plugin declaration.",
      "本插件未声明所选服务需要的权限，请更新插件声明。",
    ],
    "consumer-inactive": [
      "Enable and approve this plugin to use the selected connection.",
      "请启用并确认本插件，以使用所选连接。",
    ],
    "consumer-unavailable": [
      "Resolve this plugin's other unavailable dependencies before using the connection.",
      "请先解决本插件其他不可用的依赖，再使用此连接。",
    ],
  };
  if (connection.state === "version-mismatch") {
    const required = connection.requirement.apiVersion;
    return connection.offeredVersion === undefined
      ? zh
        ? `尚无提供方支持所需版本 ${required}，请更新为兼容的插件版本。`
        : `No provider supports the required version ${required}. Update to compatible plugin versions.`
      : zh
        ? `需要版本 ${required}，当前提供方为版本 ${connection.offeredVersion}。请更新为兼容的插件版本。`
        : `Version ${required} is required; the provider offers version ${connection.offeredVersion}. Update to compatible plugin versions.`;
  }
  return help[connection.state]?.[zh ? 1 : 0];
}

function groupRows(rows: readonly ExtensionAccessRow[]) {
  const groups = new Map<
    string,
    { id: string; title: string; rows: ExtensionAccessRow[] }
  >();
  for (const row of rows) {
    let group = groups.get(row.group.id);
    if (!group) {
      group = { ...row.group, rows: [] };
      groups.set(group.id, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()];
}

/** Shared catalog for the host, installation review and independent plugins. */
export function ExtensionAccessCatalog({
  requested,
  catalog,
  provided,
  compact = false,
  view = "standard",
  locale,
  reviewContext = "installed",
  className,
}: ExtensionAccessCatalogProps) {
  const ui = useUi();
  const copy = (locale ?? ui.locale).startsWith("zh") ? chinese : english;
  const titleId = useId();
  const [showAll, setShowAll] = useState(false);
  const [effect, setEffect] = useState<ExtensionAccessEffect | "all">("all");
  const [query, setQuery] = useState("");
  const allVisible = !compact && showAll;
  const keyword = query.trim().toLocaleLowerCase();
  const matches = (row: ExtensionAccessRow) =>
    (compact ||
      effect === "all" ||
      (row.effects ?? [row.effect]).includes(effect)) &&
    (compact ||
      !keyword ||
      [
        row.title,
        row.description,
        row.reason,
        row.connection && copy.connection[row.connection.state],
        row.providerName,
        row.group.title,
        row.group.id,
        row.id,
        row.technicalTarget,
        row.operationTarget,
        ...(row.declaredBy ?? []),
        ...(row.serviceClients ?? []),
        ...(row.effects ?? [row.effect]).map((item) => copy.effect[item]),
        row.scope && copy.scope[row.scope],
        row.commandVisibility === "private" && copy.internal,
        ...row.tags.flatMap((tag) => [tag.id, tag.title]),
        ...(row.parameters ?? []),
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase()
        .includes(keyword));
  const filters = (
    <div
      className="yomni-extension-access-filters"
      role="group"
      aria-label={copy.operationType}
    >
      {(["all", ...effects] as const).map((item) => (
        <Button
          key={item}
          variant="quiet"
          size="small"
          aria-pressed={effect === item}
          onClick={() => setEffect(item)}
        >
          {item === "all" ? copy.all : copy.effect[item]}
        </Button>
      ))}
    </div>
  );
  const search = (
    <Input
      label={copy.search}
      hideLabel
      value={query}
      onChange={setQuery}
      placeholder={copy.search}
      leftIcon={<Search size={14} />}
      onKeyDown={(event) => {
        if (event.key === "Escape" && query) {
          event.stopPropagation();
          setQuery("");
        }
      }}
    />
  );

  if (view === "detail" && !compact) {
    const zh = (locale ?? ui.locale).startsWith("zh");
    return (
      <ExtensionAccessDetail
        requested={requested}
        provided={provided}
        catalog={catalog}
        reviewContext={reviewContext}
        className={className}
        copy={copy}
        zh={zh}
        matches={matches}
        filters={filters}
        search={search}
        reset={() => {
          setQuery("");
          setEffect("all");
        }}
        isSearching={Boolean(keyword)}
        help={(connection) => connectionHelp(connection, zh)}
        groupRows={groupRows}
      />
    );
  }
  const sources = allVisible
    ? [
        {
          id: "catalog",
          title: copy.catalog,
          rows: catalog.filter((row) => row.commandVisibility !== "private"),
          provided: false,
        },
      ]
    : [
        {
          id: "requested",
          title: copy.requested,
          rows: requested,
          provided: false,
        },
        {
          id: "provided",
          title: copy.provided,
          rows: provided,
          provided: true,
        },
      ];
  const sections = sources
    .map((source) => ({
      ...source,
      rows: source.rows.filter(matches),
    }))
    .filter((section) => section.rows.length > 0);

  return (
    <section
      className={cx(
        "yomni-extension-access-catalog",
        compact && "yomni-extension-access-compact",
        className,
      )}
      aria-labelledby={titleId}
    >
      <div className="yomni-extension-access-heading">
        <h3 id={titleId}>{copy.title}</h3>
        {!compact && (
          <Button
            variant="quiet"
            size="small"
            aria-pressed={allVisible}
            onClick={() => setShowAll((value) => !value)}
          >
            {allVisible ? copy.thisPlugin : copy.allOperations}
          </Button>
        )}
      </div>
      {!compact && (
        <div className="yomni-extension-access-toolbar">
          {filters}
          {search}
        </div>
      )}
      {sections.map((section) => (
        <section
          key={section.id}
          className="yomni-extension-access-role"
          aria-label={section.title}
          data-access-role={section.id}
        >
          <div className="yomni-extension-access-role-heading">
            <h4>{section.title}</h4>
            <span className="yomni-extension-access-count">
              {section.rows.length}
            </span>
          </div>
          {groupRows(section.rows).map((group) => (
            <section
              key={group.id}
              className="yomni-extension-access-group"
              aria-label={group.title}
              data-access-group={group.id}
            >
              <div className="yomni-extension-access-group-heading">
                <h5>{group.title}</h5>
                <span className="yomni-extension-access-count">
                  {group.rows.length}
                </span>
              </div>
              <ul className="yomni-extension-access-list">
                {group.rows.map((row) => {
                  const badgeLabels = [
                    ...new Set(
                      [
                        ...(row.effects ?? [row.effect]).map(
                          (item) => copy.effect[item],
                        ),
                        ...row.tags.map((tag) => tag.title),
                        row.scope && copy.scope[row.scope],
                        row.commandVisibility === "private" && copy.internal,
                        (row.optional ||
                          row.connection?.requirement.optional) &&
                          copy.optional,
                        row.scope === "filesystem" &&
                          row.state === "active" &&
                          copy.approvedPaths,
                      ].filter((label): label is string => Boolean(label)),
                    ),
                  ];
                  return (
                    <li
                      key={row.id}
                      className="yomni-extension-access-row"
                      data-access-id={row.id}
                    >
                      <div className="yomni-extension-access-row-heading">
                        <strong>{row.title}</strong>
                        <div className="yomni-extension-access-badges">
                          {badgeLabels.map((label) => (
                            <span
                              className="yomni-extension-access-badge"
                              key={label}
                            >
                              {label}
                            </span>
                          ))}
                          {!section.provided && (
                            <span
                              className="yomni-extension-access-state"
                              data-state={row.state}
                            >
                              {row.state === "review" &&
                              reviewContext === "install"
                                ? copy.preInstall
                                : row.connection
                                  ? copy.connection[row.connection.state]
                                  : copy.state[row.state]}
                            </span>
                          )}
                        </div>
                      </div>
                      {(row.reason || row.description) && (
                        <p className="yomni-extension-access-description">
                          {row.description || row.reason}
                        </p>
                      )}
                      <div className="yomni-extension-access-row-footer">
                        <span className="yomni-extension-access-provider">
                          {row.providerName}
                        </span>
                        <SettingsDisclosure
                          title={copy.details}
                          className="yomni-extension-access-details"
                        >
                          <code>{row.technicalTarget ?? row.id}</code>
                          {row.reason && row.reason !== row.description && (
                            <p className="yomni-extension-access-purpose">
                              <span>{copy.purpose}: </span>
                              {row.reason}
                            </p>
                          )}
                          {!!row.parameters?.length && (
                            <div className="yomni-extension-access-parameters">
                              <span>{copy.parameters}</span>
                              {row.parameters.map((parameter) => (
                                <code key={parameter}>{parameter}</code>
                              ))}
                            </div>
                          )}
                        </SettingsDisclosure>
                      </div>
                      {row.connection &&
                        connectionHelp(
                          row.connection,
                          (locale ?? ui.locale).startsWith("zh"),
                        ) && (
                          <p
                            className="yomni-extension-access-description"
                            data-connection-state={row.connection.state}
                          >
                            {connectionHelp(
                              row.connection,
                              (locale ?? ui.locale).startsWith("zh"),
                            )}
                          </p>
                        )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </section>
      ))}
      {!sections.length && (
        <p className="yomni-extension-access-empty" role="status">
          {copy.empty}
        </p>
      )}
    </section>
  );
}
