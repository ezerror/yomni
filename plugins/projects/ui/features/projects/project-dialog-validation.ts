export type ProjectDialogErrorKey =
  | "folderExists"
  | "folderUnavailable"
  | "permission"
  | "directoryInvalid"
  | "createFailed"
  | "importFailed"
  | "renameFailed";

export function validProjectName(name: string): boolean {
  return name.trim().length > 0 && name.trim().length <= 80;
}

/** Match the existing workspace resource provider's directory-name rules. */
export function validProjectDirectoryName(name: string): boolean {
  const segment = name.trim();
  return (
    validProjectName(segment) &&
    !/[<>:"/\\|?*\u0000-\u001f]/.test(segment) &&
    !/[. ]$/.test(segment) &&
    segment !== "." &&
    segment !== ".." &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(segment)
  );
}

export function projectDialogError(
  cause: unknown,
  fallback: ProjectDialogErrorKey,
): ProjectDialogErrorKey {
  const error = cause as { code?: unknown; message?: unknown } | undefined;
  const detail = `${error?.code ?? ""} ${error?.message ?? ""}`;
  if (/\bEEXIST\b/i.test(detail)) return "folderExists";
  if (/\b(ENOENT|ENOTDIR|NOT_FOUND)\b/i.test(detail))
    return "folderUnavailable";
  if (/\b(EACCES|EPERM)\b/i.test(detail)) return "permission";
  if (/valid directory name/i.test(detail)) return "directoryInvalid";
  return fallback;
}
