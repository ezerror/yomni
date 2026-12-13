import "./plugin-detail.css";
import { useRef, useState } from "react";
import { ArrowLeft, ShieldCheck } from "@yomni/ui/icons";
import { ExtensionDetailHeader } from "@yomni/ui/extension-presentation";
import { SettingsDisclosure } from "@yomni/ui/settings";
import { handleAccessEscape } from "./PluginAccessCatalog";
import { PluginInspection, PluginSummary } from "./PluginPresentation";
import { useTranslation } from "react-i18next";
import type { PluginStatus } from "@yomni/contracts";
import { ExtensionToggle } from "./ExtensionVisuals";
import { PluginConfigForm } from "./PluginConfigForm";
import { PluginRevisionHistory } from "./PluginRevisionHistory";
import { PluginPackageHistory } from "./PluginPackageHistory";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { PluginFileAccess } from "./PluginFileAccess";
import { useCatalogFilters } from "./CatalogBrowser";
import { MarketCover } from "./MarketCover";
import { ExtensionList } from "./ExtensionList";
import { bundleMembers, bundleEnabled, bundleComplete } from "./plugin-bundles";

const packageSourceLabels = { github: "GitHub", npm: "npm", local: undefined };

interface Props {
  projectId: string;
  item: PluginStatus;
  installed: readonly PluginStatus[];
  member?: boolean;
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
  item,
  installed,
  enabled,
  member = false,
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
  const [inspecting, setInspecting] = useState(false);
  const inspectButton = useRef<HTMLButtonElement>(null);
  const { manifest } = item;
  const cover = (
    <MarketCover
      member={member}
      manifest={manifest}
      memberIcons={members.map(({ manifest }) => manifest.icon)}
    />
  );
  const actions = (
    <>
      {(item.removable ?? item.origin === "installed") && (
        <Button
          variant="outline"
          size="small"
          className="extension-danger"
          disabled={busy}
          onClick={onRemove}
        >
          {t("plugins.uninstall", { defaultValue: "Uninstall" })}
        </Button>
      )}
      {manifest.bundle ? (
        <span className="bundle-enabled-count">
          {zh
            ? `已启用 ${activeCount} / ${members.length}`
            : `${activeCount} / ${members.length} enabled`}
        </span>
      ) : (
        <span className="plugin-enable-state">
          {enabled ? (zh ? "已启用" : "Enabled") : zh ? "已停用" : "Disabled"}
        </span>
      )}
      <ExtensionToggle
        enabled={enabled}
        disabled={busy || updatingMembers}
        label={manifest.name}
        onChange={onToggle}
      />
    </>
  );
  const content = (
    <>
      {item.error && (
        <DialogNotice tone="error">
          {zh
            ? "插件未能正常加载。请检查依赖或重新启用插件。"
            : "The plugin could not load. Check its dependencies or enable it again."}
        </DialogNotice>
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
      {manifest.config && !manifest.settings && (
        <PluginConfigForm manifest={manifest} />
      )}
      {projectId &&
        projectId !== "independent" &&
        manifest.permissions.includes("yomni.fs.read") && (
          <PluginFileAccess
            key={`${manifest.id}:${projectId}`}
            owner={manifest.id}
            projectId={projectId}
            canWrite={manifest.permissions.includes("yomni.fs.write")}
          />
        )}
      {(item.package || item.revisionId) && (
        <SettingsDisclosure title={zh ? "版本历史" : "Version history"}>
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
        </SettingsDisclosure>
      )}
    </>
  );

  if (manifest.bundle)
    return (
      <div className="extension-detail yomni-extension-detail" data-with-cover>
        <ExtensionDetailHeader
          title={manifest.name}
          description={manifest.description}
          backLabel={t("extensions.back")}
          onBack={onBack}
          icon={cover}
          metadata={
            <>
              <span>v{manifest.version}</span>
              {manifest.author && <span>{manifest.author}</span>}
              <span>{source}</span>
            </>
          }
          actions={actions}
        />
        {!bundleComplete(item, installed) && (
          <DialogNotice tone="warning">
            {t("extensions.bundleIncomplete")}
          </DialogNotice>
        )}
        {content}
        {onSelectMember && onToggleMember && (
          <div className="extension-list">
            <ExtensionList
              plugins={members}
              filters={filters}
              bundle={manifest.bundle}
              pendingPluginIds={pendingPluginIds}
              catalog={installed}
              busy={busy}
              enabled={(member) => bundleEnabled(member, installed)}
              onSelect={onSelectMember}
              onTogglePlugin={onToggleMember}
            />
          </div>
        )}
      </div>
    );

  const switchView = () => {
    setInspecting(!inspecting);
    requestAnimationFrame(() =>
      inspectButton.current?.focus({ preventScroll: true }),
    );
  };
  return (
    <Dialog
      open
      title={manifest.name}
      icon={inspecting ? <ShieldCheck size={16} /> : cover}
      {...(!inspecting && {
        description: [manifest.author, "v" + manifest.version, source]
          .filter(Boolean)
          .join(" · "),
      })}
      className={
        inspecting
          ? "installed-plugin-dialog inspecting"
          : "installed-plugin-dialog"
      }
      size={inspecting ? "wide" : "default"}
      onOpenChange={(open) => {
        if (!open) onBack();
      }}
      onEscapeKeyDown={(event) => {
        if (inspecting && !handleAccessEscape(event)) {
          event.preventDefault();
          switchView();
        }
      }}
      footerStart={
        <Button
          ref={inspectButton}
          variant="quiet"
          size="small"
          className="plugin-inspect"
          aria-expanded={inspecting}
          onClick={switchView}
        >
          {inspecting ? <ArrowLeft size={14} /> : <ShieldCheck size={14} />}
          {inspecting
            ? zh
              ? "返回详情"
              : "Back to details"
            : zh
              ? "权限与技术信息"
              : "Access and technical details"}
        </Button>
      }
      footer={actions}
    >
      <div
        hidden={inspecting}
        className="extension-detail plugin-detail-summary"
      >
        <PluginSummary manifest={manifest} />
        {content}
      </div>
      {inspecting && (
        <div className="plugin-inspection">
          <PluginInspection
            manifest={manifest}
            status={item}
            installed={installed}
            source={source}
          />
        </div>
      )}
    </Dialog>
  );
}
