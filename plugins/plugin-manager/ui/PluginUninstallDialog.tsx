import { Trash2 } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import type { PluginStatus } from "@anypal/contracts";
import { Button } from "@anypal/ui/primitives";
import { Dialog, DialogNotice } from "@anypal/ui/dialog";
import { useState } from "react";
import { PluginDataRemovalOption } from "./PluginDataRemovalOption";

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
  onConfirm(clearData: boolean): void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [clearData, setClearData] = useState(false);
  const retention = clearData
    ? zh
      ? "配置和存储数据将被清除。"
      : "Settings and stored data will be deleted."
    : zh
      ? "配置和存储数据保留，重新安装后可继续使用。"
      : "Settings and stored data are kept for reinstalling.";
  const warning = item.bundledVersion
    ? zh
      ? `移除独立更新，保留程序自带版本 ${item.bundledVersion}，并在此应用中停用。${retention}`
      : `Remove the installed update. Bundled version ${item.bundledVersion} is kept and disabled in this app. ${retention}`
    : item.package || item.origin === "bundled"
      ? zh
        ? `${retention}再次启用需要重新确认权限。`
        : `${retention} Enabling again requires permission review.`
      : zh
        ? `移除本地注册，源代码目录保留。${retention}`
        : `Local registration is removed. The source directory is kept. ${retention}`;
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
            onClick={() => onConfirm(clearData)}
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
          ? "从此应用中移除所选的插件安装。"
          : "Remove the selected plugin installation from this app."}
      </p>
      <DialogNotice tone="warning">{warning}</DialogNotice>
      <PluginDataRemovalOption
        checked={clearData}
        onChange={setClearData}
        busy={busy}
      />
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
