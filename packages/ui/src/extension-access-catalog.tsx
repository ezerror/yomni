"use client";
import { useId, useState } from "react";
import { Search } from "./icons.js";
import { Button, Input } from "./primitives.js";
import { cx, useUi } from "./provider.js";
import { SettingsDisclosure } from "./settings.js";

export type ExtensionAccessEffect =
  "read" | "write" | "observe" | "external" | "execute" | "unspecified";

export type ExtensionAccessState =
  | "not-requested"
  | "review"
  | "inactive"
  | "provider-inactive"
  | "provider-missing"
  | "provider-ready"
  | "binding-required"
  | "active";

/** Presentation data only. The caller resolves declarations and runtime state. */
export interface ExtensionAccessRow {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly group: { readonly id: string; readonly title: string };
  readonly tags: readonly { readonly id: string; readonly title: string }[];
  readonly effect: ExtensionAccessEffect;
  readonly effects?: readonly ExtensionAccessEffect[] | undefined;
  readonly state: ExtensionAccessState;
  readonly providerName: string;
  readonly reason?: string | undefined;
  readonly scope?:
    "filesystem" | "project" | "conversation" | "global" | undefined;
  readonly commandVisibility?: "public" | "private" | undefined;
  readonly technicalTarget?: string | undefined;
  readonly parameters?: readonly string[] | undefined;
}

export interface ExtensionAccessCatalogProps {
  requested: readonly ExtensionAccessRow[];
  catalog: readonly ExtensionAccessRow[];
  provided: readonly ExtensionAccessRow[];
  locale?: string | undefined;
  compact?: boolean | undefined;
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
    active: "Enabled",
  },
  preInstall: "Pre-install declaration",
};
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
    active: "已启用",
  },
  preInstall: "安装前声明",
};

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
        row.providerName,
        row.group.title,
        row.group.id,
        row.id,
        row.technicalTarget,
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
        "mu-extension-access-catalog",
        compact && "mu-extension-access-compact",
        className,
      )}
      aria-labelledby={titleId}
    >
      <div className="mu-extension-access-heading">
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
        <div className="mu-extension-access-toolbar">
          <div
            className="mu-extension-access-filters"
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
        </div>
      )}
      {sections.map((section) => (
        <section
          key={section.id}
          className="mu-extension-access-role"
          aria-label={section.title}
          data-access-role={section.id}
        >
          <div className="mu-extension-access-role-heading">
            <h4>{section.title}</h4>
            <span className="mu-extension-access-count">
              {section.rows.length}
            </span>
          </div>
          {groupRows(section.rows).map((group) => (
            <section
              key={group.id}
              className="mu-extension-access-group"
              aria-label={group.title}
              data-access-group={group.id}
            >
              <div className="mu-extension-access-group-heading">
                <h5>{group.title}</h5>
                <span className="mu-extension-access-count">
                  {group.rows.length}
                </span>
              </div>
              <ul className="mu-extension-access-list">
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
                        row.scope === "filesystem" &&
                          row.state === "active" &&
                          copy.approvedPaths,
                      ].filter((label): label is string => Boolean(label)),
                    ),
                  ];
                  return (
                    <li
                      key={row.id}
                      className="mu-extension-access-row"
                      data-access-id={row.id}
                    >
                      <div className="mu-extension-access-row-heading">
                        <strong>{row.title}</strong>
                        <div className="mu-extension-access-badges">
                          {badgeLabels.map((label) => (
                            <span
                              className="mu-extension-access-badge"
                              key={label}
                            >
                              {label}
                            </span>
                          ))}
                          {!section.provided && (
                            <span
                              className="mu-extension-access-state"
                              data-state={row.state}
                            >
                              {row.state === "review" &&
                              reviewContext === "install"
                                ? copy.preInstall
                                : copy.state[row.state]}
                            </span>
                          )}
                        </div>
                      </div>
                      {(row.reason || row.description) && (
                        <p className="mu-extension-access-description">
                          {row.description || row.reason}
                        </p>
                      )}
                      <div className="mu-extension-access-row-footer">
                        <span className="mu-extension-access-provider">
                          {row.providerName}
                        </span>
                        <SettingsDisclosure
                          title={copy.details}
                          className="mu-extension-access-details"
                        >
                          <code>{row.technicalTarget ?? row.id}</code>
                          {row.reason && row.reason !== row.description && (
                            <p className="mu-extension-access-purpose">
                              <span>{copy.purpose}: </span>
                              {row.reason}
                            </p>
                          )}
                          {!!row.parameters?.length && (
                            <div className="mu-extension-access-parameters">
                              <span>{copy.parameters}</span>
                              {row.parameters.map((parameter) => (
                                <code key={parameter}>{parameter}</code>
                              ))}
                            </div>
                          )}
                        </SettingsDisclosure>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </section>
      ))}
      {!sections.length && (
        <p className="mu-extension-access-empty" role="status">
          {copy.empty}
        </p>
      )}
    </section>
  );
}
