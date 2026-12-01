import { useTranslation } from "react-i18next";
const en = {
  title: "Remote connections",
  hosts: "Remote hosts",
  manageHosts: "Manage remote hosts",
  loading: "Loading remote hosts…",
  loadFailed: "Could not load remote hosts.",
  create: "New connection",
  edit: "Edit connection",
  cancel: "Cancel",
  advanced: "Advanced settings",
  empty: "No remote connections",
  saveFailed:
    "Could not save the connection. Check the connection details and try again.",
  failed:
    "Could not complete the operation. Check the connection and credentials, then try again.",
  remove: "Remove connection",
  removeNotice:
    "Projects using this connection will remain, but remote access will be unavailable. Remote files will not be deleted.",
  confirm: "Remove",
  retry: "Retry",
};
const zh: typeof en = {
  title: "远程连接",
  hosts: "远程主机",
  manageHosts: "管理远程主机",
  loading: "正在读取远程主机…",
  loadFailed: "无法读取远程主机。",
  create: "新建连接",
  edit: "编辑连接",
  cancel: "取消",
  advanced: "高级设置",
  empty: "暂无远程连接",
  saveFailed: "无法保存连接，请检查连接信息后重试。",
  failed: "操作未完成，请检查连接和凭据后重试。",
  remove: "移除连接",
  removeNotice:
    "使用此连接的项目会保留，但将无法访问远程目录。远程文件不会被删除。",
  confirm: "移除",
  retry: "重试",
};
export function useRemoteText() {
  const { i18n } = useTranslation();
  return (key: keyof typeof en) =>
    (i18n.language.startsWith("zh") ? zh : en)[key];
}
