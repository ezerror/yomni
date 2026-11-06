import { ExtensionPoints } from "./ExtensionPoints";
import { ShieldCheck } from "@anypal/ui/icons";
import { localizeMetadata, type PluginManifest } from "@anypal/contracts";
import { useTranslation } from "react-i18next";
import { Button } from "@anypal/ui/primitives";
import { Dialog, DialogNotice, DialogSection } from "@anypal/ui/dialog";

export function PluginTrustDialog({
  manifest,
  members,
  busy,
  onCancel,
  onConfirm,
}: {
  manifest: PluginManifest;
  members?: readonly PluginManifest[] | undefined;
  busy: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { t, i18n } = useTranslation("core");
  const item = localizeMetadata(manifest, i18n.language);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
      size="wide"
      className="plugin-trust-ui-dialog"
      icon={<ShieldCheck size={21} />}
      title={t("trust.title", { name: item.name })}
      description={`${item.author ?? item.id} · ${item.version} · ${t("trust.global")}`}
      footer={
        <>
          <Button variant="quiet" disabled={busy} onClick={onCancel}>
            {t("trust.cancel")}
          </Button>
          <Button variant="primary" disabled={busy} onClick={onConfirm}>
            {t("trust.confirm")}
          </Button>
        </>
      }
    >
      {item.description && <p>{item.description}</p>}
      <ExtensionPoints manifest={item} />
      {members
        ?.filter((member) => member.id !== manifest.id)
        .map((member) => {
          const localized = localizeMetadata(member, i18n.language);
          return (
            <DialogSection key={member.id} title={localized.name}>
              <ExtensionPoints manifest={localized} />
              <ul className="plugin-trust-permissions">
                {localized.permissions.length ? (
                  localized.permissions.map((permission) => (
                    <li key={permission}>{t(`trust.${permission}`)}</li>
                  ))
                ) : (
                  <li>{t("trust.none")}</li>
                )}
              </ul>
            </DialogSection>
          );
        })}
      <DialogSection title={t("trust.permissions")}>
        <ul className="plugin-trust-permissions">
          {item.permissions.length ? (
            item.permissions.map((permission) => (
              <li key={permission}>
                <span>{t(`trust.${permission}`)}</span>
                <code>{permission}</code>
              </li>
            ))
          ) : (
            <li>{t("trust.none")}</li>
          )}
        </ul>
      </DialogSection>
      <DialogNotice tone="warning">{t("trust.warning")}</DialogNotice>
      {(manifest.hostInjection ||
        Object.keys(manifest.hostRenderers ?? {}).length > 0) && (
        <DialogNotice tone="warning">
          {i18n.language.startsWith("zh")
            ? "高权限宿主注入：此插件的 JavaScript/CSS 将在 PAL 主界面运行，可读取和修改整个界面并调用宿主已暴露的接口。它不受普通插件页面隔离保护，可能因版本更新失效。仅在信任插件作者及代码时确认。"
            : "Privileged host injection: this plugin's JavaScript/CSS runs in PAL's main interface. It can read and modify the entire interface and call exposed host APIs. It is not isolated like a normal plugin page and may break after updates. Enable only if you trust its author and code."}
        </DialogNotice>
      )}
    </Dialog>
  );
}
