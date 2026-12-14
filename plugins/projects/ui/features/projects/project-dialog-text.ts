import { useTranslation } from "react-i18next";

const en = {
  title: "Add project",
  basic: "General",
  extensions: "Project tools",
  untitled: "New project",
  local: "Local project",
  remote: "SSH project",
  create: "Create project",
  createDescription: "Create a new local project folder",
  import: "Add local folder",
  importDescription: "Choose an existing local folder",
  clone: "Clone Git repository",
  cloneDescription: "Clone a repository into a local folder",
  ssh: "Add SSH remote folder",
  sshDescription: "Connect to a folder on a remote server",
  repository: "Repository URL",
  folderName: "Folder name",
  cloneAction: "Clone",
  clonePermission:
    "Allow file writes and process execution for Projects in Plugins, then retry.",
  cloning: "Cloning repository",
  cloneBackground: "Continue in background",
  cloneCancel: "Stop clone",
  cloneCancelled:
    "Clone cancelled. If a partial folder remains, choose a different folder name to retry.",
  cloneFailed:
    "Clone failed. Check the repository address, access and save location, then try again.",
  cloneStatusFailed:
    "Cannot read clone progress. Check Background tasks or try again shortly.",
  targetExists:
    "This folder already exists. Change the folder name or add the existing folder.",
  gitUnavailable:
    "Git is unavailable. Install Git or check its PATH, then reopen Yomni.",
  authenticationFailed:
    "Git could not authenticate. Check your saved Git credentials or SSH key, then retry.",
  repositoryUnavailable:
    "Cannot access this repository. Check the address, network and access permissions.",
  name: "Project name",
  location: "Save location",
  folder: "Project folder",
  choose: "Choose folder",
  back: "Back",
  cancel: "Cancel",
  createAction: "Create",
  importAction: "Add project",
  rename: "Rename project",
  settings: "Project settings",
  appearanceLabel: "Icon and color",
  changeAppearance: "Change",
  changeAppearanceLabel: "Change project icon and color",
  workingDirectory: "Working directory",
  remoteDirectory: "Remote directory",
  remoteDirectoryUnavailable: "Directory unavailable",
  chooseAgain: "Choose again",
  relocateNotice:
    "Saving changes the project’s working directory. Existing files stay where they are.",
  relocateFailed:
    "Could not change the working directory. Choose an accessible local folder and try again.",
  folderInUse:
    "Another project already uses this folder. Choose a different folder.",
  sshConnection: "SSH connection",
  connectionLoading: "Loading connection…",
  connectionUnavailable: "Connection unavailable",
  manageConnection: "Manage connection",
  connectionEditorUnavailable:
    "Enable the SSH plugin to manage this connection.",
  copyPath: "Copy path",
  pathCopied: "Path copied",
  copyPathFailed:
    "Could not copy the path. Select the path to copy it manually.",
  appearance: "Choose project icon and color",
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
  renameFailed: "Could not save the project. Try again or reopen it.",
  pickFailed: "Could not open the folder picker. Try again.",
  sshFailed:
    "Could not complete the connection. Check the server, credentials and remote folder, then retry.",
  sshListFailed:
    "Could not load connections. Reopen this dialog and try again.",
};
const zh: Record<keyof typeof en, string> = {
  title: "添加项目",
  basic: "基本信息",
  extensions: "项目工具",
  untitled: "新项目",
  local: "本地项目",
  remote: "SSH 项目",
  create: "创建项目",
  createDescription: "创建一个新的本地项目文件夹",
  import: "添加本地目录",
  importDescription: "选择已有的本地文件夹",
  clone: "克隆 Git 仓库",
  cloneDescription: "将远程仓库克隆到本地文件夹",
  ssh: "添加 SSH 远程目录",
  sshDescription: "连接并添加远程服务器目录",
  repository: "仓库地址",
  folderName: "文件夹名称",
  cloneAction: "克隆",
  clonePermission: "请在插件中允许项目插件写入文件和运行进程后重试。",
  cloning: "正在克隆仓库",
  cloneBackground: "在后台继续",
  cloneCancel: "停止克隆",
  cloneCancelled: "克隆已取消。若留下未完成的文件夹，请修改文件夹名称后重试。",
  cloneFailed: "克隆失败，请检查仓库地址、访问权限和存放位置后重试。",
  cloneStatusFailed: "暂时无法读取克隆进度，请查看后台任务或稍后重试。",
  targetExists: "此文件夹已存在，请修改名称或添加已有文件夹。",
  gitUnavailable: "Git 不可用，请安装 Git 或检查 PATH 后重新打开 Yomni。",
  authenticationFailed:
    "Git 认证失败，请检查已保存的 Git 凭据或 SSH 密钥后重试。",
  repositoryUnavailable: "无法访问此仓库，请检查地址、网络和访问权限。",
  name: "项目名称",
  location: "存放位置",
  folder: "项目文件夹",
  choose: "选择文件夹",
  back: "返回",
  cancel: "取消",
  createAction: "创建",
  importAction: "添加项目",
  rename: "重命名项目",
  settings: "项目设置",
  appearanceLabel: "图标和颜色",
  changeAppearance: "更换",
  changeAppearanceLabel: "更换项目图标和颜色",
  workingDirectory: "工作目录",
  remoteDirectory: "远端目录",
  remoteDirectoryUnavailable: "目录不可用",
  chooseAgain: "重新选择",
  relocateNotice: "保存后项目会使用新目录，原有文件会留在原处。",
  relocateFailed: "无法更改工作目录，请选择可访问的本地文件夹后重试。",
  folderInUse: "此文件夹已被其他项目使用，请选择其他文件夹。",
  sshConnection: "SSH 连接",
  connectionLoading: "正在加载连接…",
  connectionUnavailable: "连接不可用",
  manageConnection: "管理连接",
  connectionEditorUnavailable: "请启用 SSH 插件后管理此连接。",
  copyPath: "复制路径",
  pathCopied: "已复制路径",
  copyPathFailed: "无法复制路径，请选中文本后手动复制。",
  appearance: "选择项目图标和颜色",
  save: "保存",
  working: "正在处理…",
  nameInvalid: "请输入 1–80 个字符的项目名称。",
  directoryInvalid: "请输入有效的文件夹名称。",
  folderExists: "此位置已有同名文件夹，请修改名称或使用现有文件夹。",
  folderUnavailable: "无法访问此文件夹，请重新选择后重试。",
  permission: "没有访问此文件夹的权限，请检查权限或选择其他位置。",
  createFailed: "项目创建失败，请检查名称和存放位置后重试。",
  importFailed: "项目添加失败，请检查文件夹后重试。",
  renameFailed: "项目保存失败，请重试或重新打开项目。",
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
