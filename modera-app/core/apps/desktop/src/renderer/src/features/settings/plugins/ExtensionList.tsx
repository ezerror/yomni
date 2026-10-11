import { useTranslation } from "react-i18next";
import { ManageItem } from "@modera/ui";
import type { PluginStatus, McpServerStatus } from "@modera/contracts";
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
  const { t } = useTranslation("core");
  return (
    <div className="extension-list">
      {plugins.map((item) => (
        <ManageItem
          variant="row"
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
          badge={
            item.manifest.activationScope === "global"
              ? t("plugins.globalManaged")
              : undefined
          }
          description={
            item.error
              ? t("plugins.error")
              : item.pendingGrant
                ? t("plugins.pendingGrantShort")
                : (item.manifest.description ?? "")
          }
          enabled={enabled(item)}
          onEnabledChange={() => onTogglePlugin(item)}
          onOpen={() => onSelect({ kind: "plugin", id: item.manifest.id })}
          disabled={busy}
        />
      ))}
      {servers.map((item) => (
        <ManageItem
          variant="row"
          key={item.id}
          icon={<ExtensionIcon bare kind="mcp" />}
          title={item.name}
          badge="MCP"
          description={`${t(`mcp.${item.state}`)} · ${item.url}`}
          enabled={item.state === "connected"}
          onEnabledChange={() => onToggleMcp(item)}
          onOpen={() => onSelect({ kind: "mcp", id: item.id })}
          disabled={busy}
        />
      ))}
    </div>
  );
}
