import { Trash2 } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import type { PluginStatus } from "@anypal/contracts";
import { Button } from "@anypal/ui/primitives";
import { Dialog, DialogNotice } from "@anypal/ui/dialog";

export function PluginUninstallDialog({
  item,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  item: PluginStatus;
  busy: boolean;
  error: string;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const warning = item.bundledVersion
    ? zh
      ? `移除独立更新，恢复内置版本 ${item.bundledVersion}，并在所有项目中停用。配置和存储数据保留。`
      : `Remove the update, restore bundled version ${item.bundledVersion}, and disable it in all projects. Settings and data are kept.`
    : item.package || item.origin === "bundled"
      ? zh
        ? "保留配置、存储数据和本地文件，重新安装后可继续使用。再次启用需要重新确认权限。"
        : "Settings, stored data and local files are kept for reinstalling. Enabling again requires permission review."
      : zh
        ? "移除本地注册并清除插件配置，源文件和存储数据保留。之后可重新导入。"
        : "Local registration and settings are removed. Source files and stored data are kept; you can import it again.";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
      className="plugin-uninstall-ui-dialog"
      icon={<Trash2 size={21} />}
      title={
        zh
          ? `卸载「${item.manifest.name}」？`
          : `Uninstall ${item.manifest.name}?`
      }
      footer={
        <>
          <Button variant="quiet" disabled={busy} onClick={onCancel}>
            {zh ? "取消" : "Cancel"}
          </Button>
          <Button
            variant="primary"
            data-tone="danger"
            disabled={busy || !!item.dependents?.length}
            onClick={onConfirm}
          >
            {busy
              ? zh
                ? "正在卸载…"
                : "Uninstalling…"
              : zh
                ? "确认卸载"
                : "Uninstall"}
          </Button>
        </>
      }
    >
      <p>
        {zh
          ? "卸载后，所有项目将停止使用这个插件。"
          : "This plugin will stop being available in all projects."}
      </p>
      <DialogNotice tone="warning">{warning}</DialogNotice>
      {!!item.dependents?.length && (
        <DialogNotice tone="warning">
          {zh
            ? "以下插件依赖它，请先卸载这些插件："
            : "Uninstall these dependent plugins first:"}
          <ul>
            {item.dependents.map((dependency) => (
              <li key={dependency.id}>
                {dependency.name} ({dependency.id})
              </li>
            ))}
          </ul>
        </DialogNotice>
      )}
      {error && (
        <DialogNotice tone="error">
          {zh
            ? "卸载失败，请重试。若仍失败，请重启应用。"
            : "Uninstall failed. Try again; restart the app if it keeps failing."}
          <details>
            <summary>{zh ? "技术详情" : "Technical details"}</summary>
            <code>{error}</code>
          </details>
        </DialogNotice>
      )}
    </Dialog>
  );
}
