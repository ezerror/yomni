import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isRemotePath } from "@anypal/plugin-sdk/workspace-path";
/** Native CLI execution remains local; project image reads reject traversal, links and devices. */
export async function projectResourcePath(
  workspace: string,
  path: string,
): Promise<string> {
  if (isRemotePath(workspace))
    throw new Error("SSH CLI execution is unavailable; select an API model");
  if (
    typeof path !== "string" ||
    !path ||
    path.length > 2000 ||
    isAbsolute(path)
  )
    throw new Error("RESOURCE_PATH_INVALID");
  const parts = path.replace(/^\.\//, "").split(/[\\/]/);
  if (
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        part.toLowerCase() === ".git" ||
        /[:\x00-\x1f<>"|?*]/.test(part) ||
        /[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    )
  )
    throw new Error("RESOURCE_PATH_INVALID");
  let target = await realpath(workspace);
  for (let index = 0; index < parts.length; index++) {
    target = join(target, parts[index]!);
    const info = await lstat(target);
    if (
      info.isSymbolicLink() ||
      (index < parts.length - 1 ? !info.isDirectory() : !info.isFile())
    )
      throw new Error("RESOURCE_PATH_UNSAFE");
  }
  return target;
}
