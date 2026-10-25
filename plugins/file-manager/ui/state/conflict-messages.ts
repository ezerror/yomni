import { resolveLocale } from "@anypal/contracts";

const en = {
  "conflict.title": "File changed on disk. Review before saving.",
  "conflict.edit": "Edit",
  "conflict.reject": "Reject",
  "conflict.accept": "Accept",
  "conflict.editHint": "Continue editing the new version",
  "conflict.rejectHint": "Use the old version",
  "conflict.acceptHint": "Use and save the new version",
  "conflict.diskOld": "Removed: disk · Added: your edits",
  "conflict.diskNew": "Removed: your copy · Added: disk",
  "conflict.updated": "File changed again. Review the updated differences.",
  "conflict.failed":
    "Could not resolve the conflict. Your edits are preserved.",
  "conflict.tooComplex": "Large changes. Showing both versions.",
  "conflict.old": "Old version",
  "conflict.new": "New version",
};
const zh: typeof en = {
  "conflict.title": "文件已被外部修改，请先处理差异。",
  "conflict.edit": "编辑",
  "conflict.reject": "拒绝",
  "conflict.accept": "接受",
  "conflict.editHint": "继续编辑新版本",
  "conflict.rejectHint": "采用旧版本",
  "conflict.acceptHint": "采用并保存新版本",
  "conflict.diskOld": "删除：磁盘内容 · 新增：你的修改",
  "conflict.diskNew": "删除：原内容 · 新增：磁盘内容",
  "conflict.updated": "文件再次变化，请查看更新后的差异。",
  "conflict.failed": "无法处理冲突，你的修改已保留。",
  "conflict.tooComplex": "变更较大，已分别展示两个版本。",
  "conflict.old": "旧版本",
  "conflict.new": "新版本",
};
export function conflictText(locale: string, key: keyof typeof en) {
  return resolveLocale(locale, ["zh", "en"]) === "zh" ? zh[key] : en[key];
}
