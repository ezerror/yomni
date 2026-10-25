import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginManifest, PluginStatus } from "@anypal/contracts";
import { Button, Input } from "@anypal/ui";
import {
  collectPluginAccess,
  type AccessEffect,
  type AccessRow,
  type AccessState,
} from "./plugin-access-catalog";

const effects: readonly AccessEffect[] = [
  "read",
  "write",
  "observe",
  "external",
  "execute",
  "unspecified",
];

export function PluginAccessCatalog({
  manifest,
  installed = [],
  status,
  compact = false,
  available = [],
}: {
  manifest: PluginManifest;
  installed?: readonly PluginStatus[] | undefined;
  status?: PluginStatus | undefined;
  compact?: boolean;
  available?: readonly PluginManifest[];
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [showAll, setShowAll] = useState(false);
  const [effect, setEffect] = useState<AccessEffect | "all">("all");
  const [query, setQuery] = useState("");
  const { requested, catalog, provided } = collectPluginAccess(
    manifest,
    installed,
    status,
    i18n.language,
    available,
  );
  const rows = (showAll ? catalog : requested).filter(
    (row) =>
      (effect === "all" || row.effect === effect) &&
      `${row.title} ${row.description} ${row.providerName}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  const effectNames: Record<AccessEffect, string> = zh
    ? {
        read: "读取",
        write: "写入",
        observe: "订阅",
        external: "外部访问",
        execute: "执行",
        unspecified: "未细化",
      }
    : {
        read: "Read",
        write: "Write",
        observe: "Observe",
        external: "External",
        execute: "Execute",
        unspecified: "Unspecified",
      };
  const scopes = zh
    ? {
        filesystem: "文件范围",
        project: "项目",
        conversation: "会话",
        global: "应用",
      }
    : {
        filesystem: "File area",
        project: "Project",
        conversation: "Conversation",
        global: "App",
      };
  const states: Record<AccessState, string> = zh
    ? {
        "not-requested": "未申请",
        review: status ? "待确认" : "安装前声明",
        inactive: "未启用",
        "provider-inactive": "提供者未启用",
        "provider-missing": "提供者未安装",
        "provider-ready": "提供者已启用",
        active: "已启用",
      }
    : {
        "not-requested": "Not requested",
        review: status ? "Pending approval" : "Pre-install declaration",
        inactive: "Disabled",
        "provider-inactive": "Provider disabled",
        "provider-missing": "Provider not installed",
        "provider-ready": "Provider enabled",
        active: "Enabled",
      };
  const renderRow = (row: AccessRow, isProvided = false) => (
    <li key={row.id} className="plugin-access-row">
      <div className="plugin-access-row-heading">
        <strong>{row.title}</strong>
        {!isProvided && (
          <span
            className={`plugin-access-state plugin-access-state-${row.state}`}
          >
            {states[row.state]}
          </span>
        )}
      </div>
      <p>{row.reason || row.description}</p>
      <div className="plugin-access-meta">
        <span>{effectNames[row.effect]}</span>
        <span>{row.providerName}</span>
        {row.commandVisibility === "private" && (
          <span>{zh ? "插件内部命令" : "Plugin internal command"}</span>
        )}
        {row.scope && <span>{scopes[row.scope]}</span>}
        {row.scope === "filesystem" && row.state === "active" && (
          <span>{zh ? "按已批准路径生效" : "Subject to approved paths"}</span>
        )}
      </div>
      <details>
        <summary>{zh ? "开发者信息" : "Developer details"}</summary>
        <code>{row.technicalTarget ?? row.id}</code>
      </details>
    </li>
  );
  return (
    <section
      className={`plugin-access-catalog${compact ? " plugin-access-catalog-compact" : ""}`}
    >
      <div className="plugin-access-heading">
        <div>
          <h3>{zh ? "数据与操作能力" : "Data and operations"}</h3>
          <p>
            {status
              ? zh
                ? "清单声明与当前启用状态；服务调用还取决于绑定和具体资源。"
                : "Manifest declarations and enablement; service calls also depend on bindings and resources."
              : zh
                ? "安装前的清单声明；授权与资源范围在启用和调用时检查。"
                : "Pre-install declarations; grants and resources are checked on enablement and calls."}
          </p>
        </div>
        {!compact && (
          <Button
            variant="quiet"
            size="small"
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll
              ? zh
                ? "本插件"
                : "This plugin"
              : zh
                ? "全部能力"
                : "All operations"}
          </Button>
        )}
      </div>
      {!compact && (
        <div className="plugin-access-toolbar">
          <div
            className="plugin-access-filters"
            role="group"
            aria-label={zh ? "操作类型" : "Operation type"}
          >
            <Button
              variant={effect === "all" ? "outline" : "quiet"}
              size="small"
              onClick={() => setEffect("all")}
            >
              {zh ? "全部" : "All"}
            </Button>
            {effects.map((item) => (
              <Button
                key={item}
                variant={effect === item ? "outline" : "quiet"}
                size="small"
                onClick={() => setEffect(item)}
              >
                {effectNames[item]}
              </Button>
            ))}
          </div>
          <Input
            label={zh ? "搜索能力" : "Search operations"}
            hideLabel
            value={query}
            onChange={setQuery}
            placeholder={zh ? "搜索能力" : "Search operations"}
          />
        </div>
      )}
      {rows.length ? (
        <ul className="plugin-access-list">
          {rows.map((row) => renderRow(row))}
        </ul>
      ) : (
        <p className="plugin-access-empty">
          {zh ? "没有符合条件的能力。" : "No matching operations."}
        </p>
      )}
      {!compact && !showAll && provided.length > 0 && (
        <details className="plugin-access-provided">
          <summary>
            {zh
              ? `本插件声明 ${provided.length} 项能力和命令`
              : `Declares ${provided.length} operations and commands`}
          </summary>
          <ul className="plugin-access-list">
            {provided.map((row) => renderRow(row, true))}
          </ul>
        </details>
      )}
    </section>
  );
}
