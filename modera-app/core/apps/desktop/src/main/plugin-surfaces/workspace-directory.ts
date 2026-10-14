import { lstat, opendir, realpath } from "@modera/plugin-sdk/workspace-fs";
import { isAbsolute, join, relative } from "@modera/plugin-sdk/workspace-path";

export function workspaceRelativePath(path: string): string {
  if (
    path.length > 4096 ||
    /[\0\\:]/.test(path) ||
    isAbsolute(path) ||
    path
      .split("/")
      .some(
        (part) =>
          part !== "" &&
          (part.endsWith(".") ||
            part.endsWith(" ") ||
            part.toLowerCase() === ".git"),
      )
  )
    throw new Error("Expected a workspace-relative directory path");
  return path;
}

/** Resolve every ancestor without following links; serve at most one bounded page. */
export async function readWorkspaceDirectory(
  root: string,
  path = "",
  offset = 0,
  check = () => {},
) {
  workspaceRelativePath(path);
  if (root.startsWith("ssh://"))
    throw new Error(
      "Frontend directory access currently supports local workspaces only",
    );
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 200000)
    throw new Error("Invalid directory offset");
  check();
  const canonical = await realpath(root);
  let target = canonical;
  for (const part of path.split("/").filter(Boolean)) {
    target = join(target, part);
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new Error("Directory links are not supported");
  }
  const resolved = await realpath(target);
  const inside = relative(canonical, resolved);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new Error("Directory outside workspace");
  const entries: {
    name: string;
    path: string;
    kind: "file" | "directory" | "link" | "other";
    size: number;
  }[] = [];
  const verifyDirectory = async () => {
    check();
    if ((await realpath(target)) !== resolved)
      throw new Error("Directory changed during read");
    let ancestor = canonical;
    for (const part of path.split("/").filter(Boolean)) {
      ancestor = join(ancestor, part);
      if ((await lstat(ancestor)).isSymbolicLink())
        throw new Error("Directory links are not supported");
    }
    check();
  };
  await verifyDirectory();
  const directory = await opendir(resolved);
  let index = 0;
  try {
    for await (const item of directory) {
      check();
      if (item.name.toLowerCase() === ".git") continue;
      if (index++ < offset) continue;
      if (entries.length === 200) {
        await verifyDirectory();
        return { entries, nextOffset: offset + entries.length };
      }
      await verifyDirectory();
      const info = await lstat(join(resolved, item.name));
      entries.push({
        name: item.name,
        path: path ? `${path}/${item.name}` : item.name,
        kind: info.isSymbolicLink()
          ? "link"
          : info.isDirectory()
            ? "directory"
            : info.isFile()
              ? "file"
              : "other",
        size: info.size,
      });
    }
    await verifyDirectory();
    return { entries };
  } finally {
    await directory.close().catch(() => {});
  }
}
