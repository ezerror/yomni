import { ToggleRow } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { useTranslation } from "react-i18next";

export function PluginDataRemovalOption({
  checked,
  onChange,
  busy,
  sharedActive = false,
}: {
  checked: boolean;
  onChange(value: boolean): void;
  busy: boolean;
  sharedActive?: boolean;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  return (
    <>
      <ToggleRow
        label={zh ? "同时清除配置和数据" : "Also delete settings and data"}
        checked={checked}
        onCheckedChange={onChange}
        disabled={busy || sharedActive}
      />
      {(checked || sharedActive) && (
        <DialogNotice tone="warning">
          {sharedActive
            ? zh
              ? "内置版本正在使用共用数据。请先停用内置版本，再选择清除数据。"
              : "The bundled version is using shared data. Disable it before deleting that data."
            : zh
              ? "将删除此插件由 Yomni 管理的配置、存储数据、凭据和浏览器数据。源代码目录及用户项目文件保留。"
              : "Yomni-managed settings, stored data, credentials and browser data will be deleted. Source directories and project files are kept."}
        </DialogNotice>
      )}
    </>
  );
}
