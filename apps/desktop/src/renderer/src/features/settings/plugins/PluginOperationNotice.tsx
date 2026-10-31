import { RemoteHostError, operationErrorNotice } from "@anypal/contracts";
import { Button } from "@anypal/ui/primitives";
import { Dialog } from "@anypal/ui/dialog";

export function pluginOperationNotice(cause: unknown, locale: string) {
  const zh = locale.startsWith("zh");
  const directoryImport =
    cause instanceof RemoteHostError &&
    cause.source === "plugin-install-directory" &&
    cause.code === "CONFLICT";
  const fallback = operationErrorNotice(cause, locale);
  return {
    directoryImport,
    title: directoryImport
      ? zh
        ? "插件已从文件夹导入"
        : "Plugin already imported from a folder"
      : fallback.title,
    description: directoryImport
      ? zh
        ? "这个插件已经在“已安装”中，可以直接开启。若要改用安装包，请先移除当前的文件夹安装。"
        : "This plugin is already in Installed and can be enabled there. To use the package instead, first remove the folder installation."
      : fallback.description,
  };
}

/** Present plugin operations as a user action, without exposing IPC error wrappers. */
export function PluginOperationNotice({
  cause,
  locale,
  onClose,
  onViewInstalled,
}: {
  cause: unknown;
  locale: string;
  onClose(): void;
  onViewInstalled?(): void;
}) {
  if (cause == null) return null;
  const zh = locale.startsWith("zh");
  const notice = pluginOperationNotice(cause, locale);
  return (
    <Dialog
      open
      title={notice.title}
      description={notice.description}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {zh ? "关闭" : "Close"}
          </Button>
          {notice.directoryImport && onViewInstalled && (
            <Button
              variant="primary"
              onClick={() => {
                onClose();
                onViewInstalled();
              }}
            >
              {zh ? "查看已安装" : "View installed"}
            </Button>
          )}
        </>
      }
    >
      {null}
    </Dialog>
  );
}
