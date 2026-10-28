import { PluginPresentation, PluginInformation } from "./PluginPresentation";
import { useTranslation } from "react-i18next";
import type { PluginStatus } from "@anypal/contracts";
import { ExtensionToggle } from "./ExtensionVisuals";
import { PluginConfigForm } from "./PluginConfigForm";
import { ToolOverrides } from "./ToolOverrides";
import { PluginRevisionHistory } from "./PluginRevisionHistory";
import { PluginPackageHistory } from "./PluginPackageHistory";
import { Button, DialogNotice } from "@anypal/ui";
import { PluginFileAccess } from "./PluginFileAccess";

interface Props {
  projectId: string;
  sessionId?: string | undefined;
  item: PluginStatus;
  installed: readonly PluginStatus[];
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
  sessionId,
  item,
  installed,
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
    <div className="extension-detail mu-extension-detail">
      <PluginPresentation
        manifest={item.manifest}
        status={item}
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
      <div className="extension-scope-note">
        <span>
          {t(
            item.manifest.activationScope === "global"
              ? "plugins.globalManaged"
              : scope === "global"
                ? "plugins.global"
                : projectId === "independent"
                  ? "plugins.conversation"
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
          sessionId={sessionId}
          selectedScope={scope}
        />
      )}
      <PluginInformation
        manifest={item.manifest}
        tools={item.toolDefinitions}
        skills={item.skills}
        source={t(`plugins.${item.origin}`)}
      />
      {scope === "project" &&
        item.manifest.permissions.includes("pal.fs.read") && (
          <PluginFileAccess
            key={`${item.manifest.id}:${projectId}`}
            owner={item.manifest.id}
            projectId={projectId}
            canWrite={item.manifest.permissions.includes("pal.fs.write")}
          />
        )}
      {!skill && (
        <ToolOverrides
          owner={item.manifest.id}
          scope={{
            projectId: scope === "global" ? null : projectId,
            ...(sessionId ? { sessionId } : {}),
          }}
          disabled={busy || !enabled}
        />
      )}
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
