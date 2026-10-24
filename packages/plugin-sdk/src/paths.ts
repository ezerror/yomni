import { lstat, realpath } from "./workspace-fs";
import { isAbsolute, join, relative } from "./workspace-path";

/** Shared filesystem primitive, not another plugin's runtime/service. */
export async function readTarget(workspace: string, path: string) {
  if (!path || isAbsolute(path) || /[:\x00]/.test(path))
    throw new Error("Path is outside project");
  const parts = path.split(/[\\/]/).filter((part) => part && part !== ".");
  if (parts.some((part) => part === ".."))
    throw new Error("Path is outside project");
  const root = await realpath(workspace);
  let target = root;
  for (const part of parts) {
    target = join(target, part);
    if ((await lstat(target)).isSymbolicLink())
      throw new Error("Symlink reads are not supported");
  }
  target = await realpath(target);
  const offset = relative(root, target);
  if (
    offset === ".." ||
    offset.startsWith("..\\") ||
    offset.startsWith("../") ||
    isAbsolute(offset)
  )
    throw new Error("Path is outside project");
  return { root, target };
}
