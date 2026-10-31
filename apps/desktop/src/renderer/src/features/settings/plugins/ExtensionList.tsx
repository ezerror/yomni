import { useTranslation } from "react-i18next";
import {
  ExtensionCatalogItem,
  ExtensionCatalogList,
} from "@anypal/ui/extension-presentation";
import type { PluginStatus } from "@anypal/contracts";
import { ExtensionIcon } from "./ExtensionVisuals";

interface Props {
  plugins: readonly PluginStatus[];
  busy: boolean;
  enabled(item: PluginStatus): boolean;
  onSelect(item: { kind: "plugin"; id: string }): void;
  onTogglePlugin(item: PluginStatus): void;
}

export function ExtensionList({
  plugins,
  busy,
  enabled,
  onSelect,
  onTogglePlugin,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  return (
    <ExtensionCatalogList className="extension-list">
      {plugins.map((item) => (
        <ExtensionCatalogItem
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
    </ExtensionCatalogList>
  );
}
