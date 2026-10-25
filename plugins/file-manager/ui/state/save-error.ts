import {
  operationErrorDetail,
  operationErrorNotice,
  resolveLocale,
} from "@anypal/contracts";
const messages = {
  zh: {
    conflict: "文件已被外部修改，本次未保存。你的修改已保留。",
    missing: "文件已被删除或移动，本次未保存。你的修改已保留。",
    failed: "保存失败，你的修改已保留。",
  },
  en: {
    conflict: "File changed on disk. Not saved; your edits are preserved.",
    missing: "File deleted or moved. Not saved; your edits are preserved.",
    failed: "Save failed. Your edits are preserved.",
  },
};
export function isSaveConflict(error: unknown) {
  return /文件已被其他程序修改|version.*(?:mismatch|conflict)|(?:file|content).*(?:changed|conflict)|(?:REMOTE|SSH)_FILE_CONFLICT/i.test(
    operationErrorDetail(error),
  );
}
export function saveErrorText(error: unknown, locale: string) {
  const text =
    messages[resolveLocale(locale, ["zh", "en"]) as keyof typeof messages];
  const detail = operationErrorDetail(error);
  const notice = operationErrorNotice(error, locale);
  if (
    notice.kind === "permission" ||
    notice.kind === "connection" ||
    notice.kind === "timeout"
  )
    return `${text.failed} ${notice.description}`;
  if (isSaveConflict(error)) return text.conflict;
  if (/ENOENT|ENOTDIR|no such file|not found|不存在/i.test(detail))
    return text.missing;
  return text.failed;
}
