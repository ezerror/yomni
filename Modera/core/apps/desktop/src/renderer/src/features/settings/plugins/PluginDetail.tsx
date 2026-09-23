import { PluginPresentation, PluginInformation } from "./PluginPresentation";
import { useTranslation } from "react-i18next";
import type { PluginStatus } from "@modera/contracts";
import { ExtensionToggle } from "./ExtensionVisuals";
import { PluginConfigForm } from "./PluginConfigForm";
import { PluginRevisionHistory } from "./PluginRevisionHistory";
import { PluginPackageHistory } from "./PluginPackageHistory";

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
              <button
                className="extension-danger"
                disabled={busy}
                onClick={onRemove}
              >
                {t("plugins.uninstall", { defaultValue: "卸载插件" })}
              </button>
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
          {t(scope === "global" ? "plugins.global" : "plugins.project")} ·{" "}
          {t(`plugins.${item.state}`)}
        </span>
        {scope === "project" && (
          <button
            disabled={busy || item.projectOverride === null}
            onClick={onInherit}
          >
            {t("plugins.inherit")}
          </button>
        )}
      </div>
      {item.error && <p role="alert">{item.error}</p>}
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
      {item.pendingGrant && <p role="alert">{t("plugins.pendingGrant")}</p>}
      {item.issues.length > 0 && <p role="alert">{item.issues.join("; ")}</p>}
      {!skill && <p className="extension-footnote">{t("plugins.warning")}</p>}
    </div>
  );
}
