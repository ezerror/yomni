export type ProjectDialogErrorKey =
  | "folderExists"
  | "folderUnavailable"
  | "permission"
  | "directoryInvalid"
  | "createFailed"
  | "importFailed"
  | "relocateFailed"
  | "renameFailed";

export {
  validProjectName,
  validProjectDirectoryName,
} from "../../../shared/project-input";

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
