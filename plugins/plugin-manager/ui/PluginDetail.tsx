import "./plugin-detail.css";
import { PluginPresentation, PluginInformation } from "./PluginPresentation";
import { useTranslation } from "react-i18next";
import type { PluginStatus } from "@yomni/contracts";
import { ExtensionToggle } from "./ExtensionVisuals";
import { PluginConfigForm } from "./PluginConfigForm";
import { PluginRevisionHistory } from "./PluginRevisionHistory";
import { PluginPackageHistory } from "./PluginPackageHistory";
import { Button } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { PluginFileAccess } from "./PluginFileAccess";
import { useCatalogFilters } from "./CatalogBrowser";
import { MarketCover } from "./MarketCover";
import { ExtensionList } from "./ExtensionList";
import { bundleMembers, bundleEnabled, bundleComplete } from "./plugin-bundles";

const packageSourceLabels = { github: "GitHub", npm: "npm", local: undefined };

interface Props {
  projectId: string;
  sessionId?: string | undefined;
  item: PluginStatus;
  installed: readonly PluginStatus[];
  parentName?: string | undefined;
  pendingPluginIds: ReadonlySet<string>;
  enabled: boolean;
  busy: boolean;
  onBack(): void;
  onToggle(): void;
  onRemove(): void;
  onReplaceRevision(id: string): void;
  onRestorePackage(digest: string): void;
  onSelectMember?(item: { kind: "plugin"; id: string }): void;
  onToggleMember?(item: PluginStatus): void;
}
export function PluginDetail({
  projectId,
  sessionId,
  item,
  installed,
  enabled,
  parentName,
  pendingPluginIds,
  busy,
  onBack,
  onToggle,
  onRemove,
  onReplaceRevision,
  onRestorePackage,
  onSelectMember,
  onToggleMember,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  // This detail stays mounted while visiting a member, keeping its parent search intact.
  const filters = useCatalogFilters();
  const members = bundleMembers(item, installed);
  const activeCount = members.filter((member) =>
    bundleEnabled(member, installed),
  ).length;
  const updatingMembers = members.some((member) =>
    pendingPluginIds.has(member.manifest.id),
  );
  const source =
    (item.package && packageSourceLabels[item.package.source]) ??
    t(`plugins.${item.origin}`);
  return (
    <div
      className="extension-detail yomni-extension-detail"
      data-with-cover
      data-plugin-detail={!item.manifest.bundle || undefined}
    >
      <PluginPresentation
        manifest={item.manifest}
        status={item}
        source={source}
        installed={installed}
        onBack={onBack}
        cover={
          <MarketCover
            member={Boolean(parentName)}
            manifest={item.manifest}
            memberIcons={members.map(({ manifest }) => manifest.icon)}
          />
        }
        backLabel={
          parentName
            ? zh
              ? "返回" + parentName
              : "Back to " + parentName
            : t("extensions.back")
        }
        actions={
          <>
            {(item.removable ?? item.origin === "installed") && (
              <Button
                variant="outline"
                className="extension-danger"
                disabled={busy}
                onClick={onRemove}
              >
                {t("plugins.uninstall", { defaultValue: "卸载插件" })}
              </Button>
            )}
            {item.manifest.bundle && (
              <span className="bundle-enabled-count">
                {zh
                  ? `已启用 ${activeCount} / ${members.length}`
                  : `${activeCount} / ${members.length} enabled`}
              </span>
            )}
            {!item.manifest.bundle && (
              <span className="plugin-enable-state">
                {enabled
                  ? zh
                    ? "已启用"
                    : "Enabled"
                  : zh
                    ? "已停用"
                    : "Disabled"}
              </span>
            )}
            <ExtensionToggle
              enabled={enabled}
              disabled={busy || updatingMembers}
              label={item.manifest.name}
              onChange={onToggle}
            />
          </>
        }
      />
      {item.error && (
        <DialogNotice tone="error">
          {zh
            ? "插件未能正常加载。请检查依赖或重新启用插件。"
            : "The plugin could not load. Check its dependencies or enable it again."}
        </DialogNotice>
      )}
      {item.manifest.bundle && !bundleComplete(item, installed) && (
        <DialogNotice tone="warning">
          {t("extensions.bundleIncomplete")}
        </DialogNotice>
      )}
      {item.package && (
        <PluginPackageHistory
          item={item}
          busy={busy}
          onRestore={onRestorePackage}
        />
      )}
      {item.revisionId && (
        <PluginRevisionHistory
          item={item}
          busy={busy}
          onReplace={onReplaceRevision}
        />
      )}
      {item.manifest.config && !item.manifest.settings && (
        <PluginConfigForm manifest={item.manifest} />
      )}
      {item.manifest.bundle && onSelectMember && onToggleMember ? (
        <div className="extension-list">
          <ExtensionList
            plugins={members}
            filters={filters}
            bundle={item.manifest.bundle}
            pendingPluginIds={pendingPluginIds}
            catalog={installed}
            busy={busy}
            enabled={(member) => bundleEnabled(member, installed)}
            onSelect={onSelectMember}
            onTogglePlugin={onToggleMember}
          />
        </div>
      ) : (
        <PluginInformation
          manifest={item.manifest}
          tools={item.toolDefinitions}
          skills={item.skills}
        />
      )}
      {projectId &&
        projectId !== "independent" &&
        item.manifest.permissions.includes("yomni.fs.read") && (
          <PluginFileAccess
            key={`${item.manifest.id}:${projectId}`}
            owner={item.manifest.id}
            projectId={projectId}
            canWrite={item.manifest.permissions.includes("yomni.fs.write")}
          />
        )}
      {item.pendingGrant && (
        <DialogNotice tone="warning">{t("plugins.pendingGrant")}</DialogNotice>
      )}
      {item.issues.length > 0 && (
        <DialogNotice tone="error">
          {zh
            ? "部分插件声明不可用，请检查版本和依赖。"
            : "Some plugin declarations are unavailable. Check the version and dependencies."}
        </DialogNotice>
      )}
    </div>
  );
}
