import { useTranslation } from "react-i18next";
import type { PluginStatus, McpServerStatus } from "@modera/contracts";
import { ExtensionIcon, ExtensionToggle } from "./ExtensionVisuals";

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
        <div className="extension-row" key={item.manifest.id}>
          <button
            className="extension-row-main"
            onClick={() => onSelect({ kind: "plugin", id: item.manifest.id })}
          >
            <ExtensionIcon
              icon={item.manifest.icon}
              kind={item.manifest.kind ?? "plugin"}
              {...(item.manifest.category
                ? { category: item.manifest.category }
                : {})}
            />
            <span>
              <strong>{item.manifest.name}</strong>
              <small>
                {item.error
                  ? t("plugins.error")
                  : item.pendingGrant
                    ? t("plugins.pendingGrantShort")
                    : item.manifest.description}
              </small>
            </span>
          </button>
          <ExtensionToggle
            enabled={enabled(item)}
            disabled={busy}
            label={item.manifest.name}
            onChange={() => onTogglePlugin(item)}
          />
        </div>
      ))}
      {servers.map((item) => (
        <div className="extension-row" key={item.id}>
          <button
            className="extension-row-main"
            onClick={() => onSelect({ kind: "mcp", id: item.id })}
          >
            <ExtensionIcon kind="mcp" />
            <span>
              <strong>
                {item.name} <em>MCP</em>
              </strong>
              <small>
                {t(`mcp.${item.state}`)} · {item.url}
              </small>
            </span>
          </button>
          <ExtensionToggle
            enabled={item.state === "connected"}
            disabled={busy}
            label={item.name}
            onChange={() => onToggleMcp(item)}
          />
        </div>
      ))}
    </div>
  );
}
