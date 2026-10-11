import { PluginPresentation, PluginInformation } from "./PluginPresentation";
import { useTranslation } from "react-i18next";
import type { PluginStatus } from "@modera/contracts";
import { ExtensionToggle } from "./ExtensionVisuals";
import { PluginConfigForm } from "./PluginConfigForm";
import { PluginRevisionHistory } from "./PluginRevisionHistory";
import { PluginPackageHistory } from "./PluginPackageHistory";
import { Button, DialogNotice } from "@modera/ui";

interface Props {
  projectId: string;
  item: PluginStatus;
  enabled: boolean;
  busy: boolean;
  scope: "global" | "project";
  onBack(): void;
  onToggle(): void;
  onInherit(): void;
  onRemove(): void;
  onReplaceRevision(id: string): void;
  onRestorePackage(digest: string): void;
}
export function PluginDetail({
  projectId,
  item,
  enabled,
  busy,
  scope,
  onBack,
  onToggle,
  onInherit,
  onRemove,
  onReplaceRevision,
  onRestorePackage,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  const skill = item.manifest.kind === "skill";
  return (
    <div className="extension-detail">
      <PluginPresentation
        manifest={item.manifest}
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
      <div className="extension-scope-note">
        <span>
          {t(
            item.manifest.activationScope === "global"
              ? "plugins.globalManaged"
              : scope === "global"
                ? "plugins.global"
                : "plugins.project",
          )}{" "}
          · {t(`plugins.${item.state}`)}
        </span>
        {scope === "project" && item.manifest.activationScope !== "global" && (
          <Button
            variant="quiet"
            disabled={busy || item.projectOverride === null}
            onClick={onInherit}
          >
            {t("plugins.inherit")}
          </Button>
        )}
      </div>
      {item.error && <DialogNotice tone="error">{item.error}</DialogNotice>}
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
        <PluginConfigForm
          key={projectId}
          manifest={item.manifest}
          projectId={projectId}
        />
      )}
      <PluginInformation
        manifest={item.manifest}
        tools={item.toolDefinitions}
        skills={item.skills}
        source={t(`plugins.${item.origin}`)}
      />
      {item.pendingGrant && (
        <DialogNotice tone="warning">{t("plugins.pendingGrant")}</DialogNotice>
      )}
      {item.issues.length > 0 && (
        <DialogNotice tone="error">{item.issues.join("; ")}</DialogNotice>
      )}
      {!skill && <p className="extension-footnote">{t("plugins.warning")}</p>}
    </div>
  );
}
