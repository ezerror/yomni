import { parseFileReference } from "@yomni/ui/files";

/** Only the standard file-opening resource shape is eligible for tab reuse. */
export function panelFileTarget(resource?: string) {
  if (!resource) return;
  try {
    const value = JSON.parse(resource) as Record<string, unknown> | null;
    if (
      typeof value?.path !== "string" ||
      !value.path ||
      Object.keys(value).some((key) =>
        !["path", "line", "column", "endLine", "endColumn", "navigationId"].includes(key),
      )
    ) return;
    return {
      path: value.path,
      located: typeof value.line === "number",
      ...(typeof value.navigationId === "string" && value.navigationId
        ? { navigationId: value.navigationId }
        : {}),
    };
  } catch {
    return;
  }
}

export function panelFileKey(path: string, workspace = ""): string {
  if (/^file:/i.test(path)) path = parseFileReference(path)?.path ?? path;
  if (/^ssh:\/\//i.test(path)) return path;
  if (/^ssh:\/\//i.test(workspace)) {
    try {
      const base = new URL(workspace);
      if (path.startsWith("/")) base.pathname = "/";
      if (!base.pathname.endsWith("/")) base.pathname += "/";
      const encoded = path.replace(/^\//, "").split("/").map(encodeURIComponent).join("/");
      return new URL(encoded, base).href;
    } catch {
      return path;
    }
  }
  const windows = /^(?:\/?[a-z]:[\\/]|\\\\)/i.test(path || workspace) ||
    /^(?:\/?[a-z]:[\\/]|\\\\)/i.test(workspace);
  const slashes = (value: string) => value.replace(/\\/g, "/").replace(/^\/([a-z]:\/)/i, "$1");
  path = slashes(path);
  if (!/^(?:[a-z]:\/|\/)/i.test(path) && workspace)
    path = `${slashes(workspace).replace(/\/$/, "")}/${path}`;
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === ".") continue;
    if (part === ".." && parts.length > 1) parts.pop();
    else parts.push(part);
  }
  const normalized = parts.join("/");
  return windows ? normalized.toLowerCase() : normalized;
}
