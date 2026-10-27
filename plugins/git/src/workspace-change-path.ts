import { fileURLToPath } from "node:url";
import native from "node:path";
import {
  isAbsolute,
  isRemotePath,
  relative,
  resolve,
} from "@anypal/plugin-sdk/workspace-path";

/** Turn cards contain project changes, independently of which tool/plugin wrote them. */
export function workspaceChangePath(
  path: string,
  workspace?: string,
): string | undefined {
  if (!workspace || !path || path.includes("\0")) return;
  try {
    const localUri = path.startsWith("file://");
    if (localUri) path = fileURLToPath(path);
    if (isRemotePath(workspace) && (localUri || /^[a-z]:[\\/]/i.test(path)))
      return;
    if (!isRemotePath(workspace) && isRemotePath(path)) return;
    const target = localUri ? path : resolve(workspace, path);
    const rel = relative(workspace, target);
    if (
      !rel ||
      isAbsolute(rel) ||
      rel === ".." ||
      rel.startsWith("../") ||
      rel.startsWith("..\\")
    )
      return;
    return isRemotePath(workspace) ? rel : rel.split(native.sep).join("/");
  } catch {
    return;
  }
}
