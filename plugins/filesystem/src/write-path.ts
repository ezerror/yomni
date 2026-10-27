import { realpath, stat } from "./files";
import {
  resolve,
  dirname,
  basename,
  isRemotePath,
  workspaceUri,
  remotePath,
} from "@anypal/plugin-sdk/workspace-path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

export function localPath(workspace: string, path: string) {
  if (typeof path !== "string") throw new Error("File path required");
  const normalized = path
    .trim()
    .replace(/\0/g, "")
    .replace(/^\uFEFF/, "");
  if (!normalized) throw new Error("File path must not be empty");
  // An explicit local file URI remains local even when the selected workspace is SSH.
  // The host file command still authorizes the resulting real path.
  if (normalized.startsWith("file://")) return fileURLToPath(normalized);
  if (isRemotePath(workspace) && /^~(?:\/|$)/.test(normalized)) {
    if (normalized.split("/").includes(".."))
      throw new Error("Use an absolute server path when traversing above ~");
    return workspaceUri(
      remotePath(workspace).profileId,
      "/~" + normalized.slice(1),
    );
  }
  return resolve(
    workspace,
    normalized === "~"
      ? homedir()
      : /^~[/\\]/.test(normalized)
        ? resolve(homedir(), normalized.slice(2))
        : normalized,
  );
}

/** Resolve existing links without imposing a project boundary. */
export async function writeTarget(workspace: string, path: string) {
  const root = resolve(workspace);
  async function resolveTarget(
    target: string,
    parent: boolean,
  ): Promise<string> {
    try {
      const actual = await realpath(target);
      const info = await stat(actual);
      if (parent ? !info.isDirectory() : !info.isFile())
        throw new Error("Expected regular file and directory parents");
      return actual;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const directory = dirname(target);
      if (directory === target) throw error;
      const actualParent = await resolveTarget(directory, true);
      const actual = resolve(actualParent, basename(target));
      return actual;
    }
  }
  return { root, target: await resolveTarget(localPath(root, path), false) };
}
