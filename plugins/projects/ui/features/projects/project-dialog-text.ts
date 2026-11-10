import { useTranslation } from "react-i18next";

const en = {
  title: "New project",
  create: "New local project",
  import: "Use an existing folder",
  ssh: "SSH remote project",
  name: "Project name",
  location: "Save location",
  folder: "Project folder",
  choose: "Choose folder",
  back: "Back",
  cancel: "Cancel",
  createAction: "Create",
  importAction: "Add project",
  rename: "Rename project",
  save: "Save",
  working: "Working…",
  nameInvalid: "Enter a project name of 1–80 characters.",
  directoryInvalid: "Enter a valid folder name.",
  folderExists:
    "A folder with this name already exists. Change the name or use the existing folder.",
  folderUnavailable:
    "This folder is unavailable. Choose another folder and try again.",
  permission:
    "Cannot access this folder. Check its permissions or choose another location.",
  createFailed:
    "Could not create the project. Check the name and location, then try again.",
  importFailed: "Could not add the project. Check the folder and try again.",
  renameFailed: "Could not save the name. Try again or reopen the project.",
  pickFailed: "Could not open the folder picker. Try again.",
  sshFailed:
    "Could not complete the connection. Check the server, credentials and remote folder, then retry.",
  sshListFailed:
    "Could not load connections. Reopen this dialog and try again.",
};
const zh: Record<keyof typeof en, string> = {
  title: "新建项目",
  create: "新建本地项目",
  import: "使用现有文件夹",
  ssh: "SSH 远程项目",
  name: "项目名称",
  location: "存放位置",
  folder: "项目文件夹",
  choose: "选择文件夹",
  back: "返回",
  cancel: "取消",
  createAction: "创建",
  importAction: "添加项目",
  rename: "重命名项目",
  save: "保存",
  working: "正在处理…",
  nameInvalid: "请输入 1–80 个字符的项目名称。",
  directoryInvalid: "请输入有效的文件夹名称。",
  folderExists: "此位置已有同名文件夹，请修改名称或使用现有文件夹。",
  folderUnavailable: "无法访问此文件夹，请重新选择后重试。",
  permission: "没有访问此文件夹的权限，请检查权限或选择其他位置。",
  createFailed: "项目创建失败，请检查名称和存放位置后重试。",
  importFailed: "项目添加失败，请检查文件夹后重试。",
  renameFailed: "名称保存失败，请重试或重新打开项目。",
  pickFailed: "无法打开文件夹选择器，请重试。",
  sshFailed: "连接操作未完成，请检查服务器、认证信息和远程目录后重试。",
  sshListFailed: "无法加载连接，请重新打开弹窗后重试。",
};

export type ProjectDialogTextKey = keyof typeof en;

export function useProjectDialogText() {
  const { i18n } = useTranslation("core");
  const messages = (i18n.resolvedLanguage ?? i18n.language).startsWith("zh")
    ? zh
    : en;
  return (key: ProjectDialogTextKey): string => messages[key];
}
