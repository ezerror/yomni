import {
  operationErrorDetail,
  operationErrorNotice,
  resolveLocale,
} from "@yomni/contracts";

const messages = {
  zh: {
    failed: "操作失败，请重试。",
    read: "无法读取文件，请重试。",
    list: "无法读取目录，请重试。",
    search: "搜索失败，请重试。",
    create: "新建失败，请检查名称后重试。",
    rename: "重命名失败，请检查名称后重试。",
    delete: "删除失败，请重试。",
    "git-status": "无法读取 Git 状态，请重试。",
    git: "此文件夹不是 Git 仓库。",
    permission: "没有操作权限，请检查授权。",
    missing: "文件或文件夹已移动或删除。",
    connection: "连接不可用，请检查连接后重试。",
    timeout: "操作超时，请重试。",
    link: "无法打开链接，请检查打开方式。",
    play: "无法开始播放，请重试或使用外部应用。",
    fullscreen: "无法进入全屏，请重试。",
    directory: "无法读取目录，请重试。",
    preview: "无法打开文件，请重试。",
    "copy-file": "无法复制整个文件，请重新打开后重试。",
    "quote-selection": "无法引用选区，请打开对应聊天后重试。",
  },
  en: {
    failed: "Operation failed. Please retry.",
    read: "Cannot read the file. Please retry.",
    list: "Cannot read the folder. Please retry.",
    search: "Search failed. Please retry.",
    create: "Cannot create the item. Check the name and retry.",
    rename: "Cannot rename the item. Check the name and retry.",
    delete: "Cannot delete the item. Please retry.",
    "git-status": "Cannot read Git status. Please retry.",
    git: "This folder is not a Git repository.",
    permission: "Access denied. Check authorization.",
    missing: "The file or folder was moved or deleted.",
    connection: "Connection unavailable. Check it and retry.",
    timeout: "Operation timed out. Please retry.",
    link: "Cannot open the link. Check the default opener.",
    play: "Cannot start playback. Retry or use an external app.",
    fullscreen: "Cannot enter fullscreen. Please retry.",
    directory: "Cannot read the folder. Please retry.",
    preview: "Cannot open the file. Please retry.",
    "copy-file": "Cannot copy the entire file. Reopen it and retry.",
    "quote-selection": "Cannot quote the selection. Open its chat and retry.",
  },
};
export function fileActionErrorText(
  error: unknown,
  locale: string,
  action = "failed",
) {
  const text =
    messages[resolveLocale(locale, ["zh", "en"]) as keyof typeof messages];
  if (/not a git repository/i.test(operationErrorDetail(error)))
    return text.git;
  const { kind } = operationErrorNotice(error, locale);
  if (kind !== "other") return text[kind];
  return text[action as keyof typeof text] ?? text.failed;
}
