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
import { ExtensionList } from "./ExtensionList";
import { bundleMembers, bundleEnabled, bundleComplete } from "./plugin-bundles";

const packageSourceLabels = { github: "GitHub", npm: "npm", local: undefined };

interface Props {
  projectId: string;
  sessionId?: string | undefined;
  item: PluginStatus;
  installed: readonly PluginStatus[];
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
  busy,
  onBack,
  onToggle,
  onRemove,
  onReplaceRevision,
  onRestorePackage,
  onSelectMember,
  onToggleMember,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  const source =
    (item.package && packageSourceLabels[item.package.source]) ??
    t(`plugins.${item.origin}`);
  return (
    <div className="extension-detail yomni-extension-detail">
      <PluginPresentation
        manifest={item.manifest}
        status={item}
        source={source}
        installed={installed}
        onBack={onBack}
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
            <ExtensionToggle
              enabled={enabled}
              disabled={busy}
              label={item.manifest.name}
              onChange={onToggle}
            />
          </>
        }
      />
      {item.error && <DialogNotice tone="error">{item.error}</DialogNotice>}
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
        <ExtensionList
          plugins={bundleMembers(item, installed)}
          catalog={installed}
          busy={busy}
          enabled={(member) => bundleEnabled(member, installed)}
          onSelect={onSelectMember}
          onTogglePlugin={onToggleMember}
        />
      ) : (
        <PluginInformation
          manifest={item.manifest}
          tools={item.toolDefinitions}
          skills={item.skills}
          source={source}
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
        <DialogNotice tone="error">{item.issues.join("; ")}</DialogNotice>
      )}
    </div>
  );
}
