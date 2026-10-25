import { useTranslation } from "react-i18next";
import { ManageItem, ManageList } from "@anypal/ui";
import type { PluginStatus, McpServerStatus } from "@anypal/contracts";
import { ExtensionIcon } from "./ExtensionVisuals";

interface Props {
  plugins: readonly PluginStatus[];
  servers: readonly McpServerStatus[];
  busy: boolean;
  enabled(item: PluginStatus): boolean;
  onSelect(item: { kind: "plugin" | "mcp"; id: string }): void;
  onTogglePlugin(item: PluginStatus): void;
  onToggleMcp(item: McpServerStatus): void;
}

export function ExtensionList({
  plugins,
  servers,
  busy,
  enabled,
  onSelect,
  onTogglePlugin,
  onToggleMcp,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  return (
    <ManageList className="extension-list">
      {plugins.map((item) => (
        <ManageItem
          variant="row"
          density="compact"
          key={item.manifest.id}
          iconBare={Boolean(item.manifest.icon?.startsWith("data:image/"))}
          icon={
            <ExtensionIcon
              bare
              icon={item.manifest.icon}
              kind={item.manifest.kind ?? "plugin"}
              {...(item.manifest.category
                ? { category: item.manifest.category }
                : {})}
            />
          }
          title={item.manifest.name}
          metadata={
            <>
              {item.origin === "bundled"
                ? zh
                  ? "内置 · "
                  : "Built-in · "
                : ""}
              {item.manifest.kind === "skill"
                ? zh
                  ? "技能"
                  : "Skill"
                : zh
                  ? "插件"
                  : "Plugin"}
            </>
          }
          status={
            item.error
              ? zh
                ? "异常"
                : "Error"
              : item.pendingGrant
                ? zh
                  ? "待授权"
                  : "Needs approval"
                : enabled(item)
                  ? zh
                    ? "已启用"
                    : "Enabled"
                  : zh
                    ? "已停用"
                    : "Disabled"
          }
          badge={
            item.manifest.activationScope === "global"
              ? t("plugins.globalManaged")
              : undefined
          }
          description={item.manifest.description ?? ""}
          enabled={enabled(item)}
          onEnabledChange={() => onTogglePlugin(item)}
          onOpen={() => onSelect({ kind: "plugin", id: item.manifest.id })}
          disabled={busy}
        />
      ))}
      {servers.map((item) => (
        <ManageItem
          variant="row"
          density="compact"
          key={item.id}
          icon={<ExtensionIcon bare kind="mcp" />}
          title={item.name}
          metadata="MCP"
          status={t(`mcp.${item.state}`)}
          description={
            item.transport === "stdio"
              ? "stdio"
              : item.transport === "sse"
                ? "SSE"
                : "Streamable HTTP"
          }
          enabled={item.enabled ?? false}
          onEnabledChange={() => onToggleMcp(item)}
          onOpen={() => onSelect({ kind: "mcp", id: item.id })}
          disabled={busy}
        />
      ))}
    </ManageList>
  );
}
