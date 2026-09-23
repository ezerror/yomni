import { useEffect, useRef } from "react";
import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PluginStatus } from "@modera/contracts";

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
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="plugin-trust-dialog plugin-uninstall-dialog"
      aria-labelledby="uninstall-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <header>
        <Trash2 size={21} />
        <h2 id="uninstall-title">
          {zh
            ? `卸载「${item.manifest.name}」？`
            : `Uninstall ${item.manifest.name}?`}
        </h2>
      </header>
      <p>
        {zh
          ? "卸载后，所有项目将停止使用这个插件。"
          : "This plugin will stop being available in all projects."}
      </p>
      <p className="trust-warning">
        {item.package || item.origin === "bundled"
          ? zh
            ? "保留配置、存储数据和本地文件，重新安装后可继续使用。再次启用需要重新确认权限。"
            : "Settings, stored data and local files are kept for reinstalling. Enabling again requires permission review."
          : zh
            ? "移除本地注册并清除插件配置，源文件和存储数据保留。之后可重新导入。"
            : "Local registration and settings are removed. Source files and stored data are kept; you can import it again."}
      </p>
      {error && (
        <p role="alert" className="extension-error">
          {error}
        </p>
      )}
      <footer>
        <button autoFocus disabled={busy} onClick={onCancel}>
          {zh ? "取消" : "Cancel"}
        </button>
        <button
          className="extension-danger"
          disabled={busy}
          onClick={onConfirm}
        >
          {busy
            ? zh
              ? "正在卸载…"
              : "Uninstalling…"
            : zh
              ? "确认卸载"
              : "Uninstall"}
        </button>
      </footer>
    </dialog>
  );
}
