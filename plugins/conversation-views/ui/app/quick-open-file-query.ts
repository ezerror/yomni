import { parseFileReference, type FileLocation } from "@yomni/ui/files";
import { panelFileKey } from "@yomni/ui-runtime";

const windowsAbsolute = /^(?:[a-z]:[\\/]|\\\\)/i;
const sshUri = /^ssh:\/\//i;

type FileQuery = {
  needle: string;
  location: FileLocation | undefined;
  directory?: string;
  exact?: string;
  outside?: boolean;
};

export function quickOpenFileQuery(
  value: string,
  workspace?: string,
): FileQuery {
  const query = value.trim();
  const decoded = parseFileReference(query);
  const location =
    /^file:/i.test(query) || decoded?.line
      ? decoded
      : parseFileReference(query, { literalPath: true });
  const path = location?.path ?? query;
  if (!path.startsWith("/") && !windowsAbsolute.test(path))
    return { needle: path.replace(/^\.\//, ""), location };

  const exact = panelFileKey(
    path,
    windowsAbsolute.test(path) && sshUri.test(workspace ?? "")
      ? undefined
      : workspace,
  );
  if (!workspace) return { exact, needle: "", location };
  const prefix = panelFileKey(workspace).replace(/\/+$/, "") + "/";
  if (!exact.startsWith(prefix) || exact === prefix)
    return { exact, needle: "", outside: true, location };

  const suffix = exact.slice(prefix.length);
  const relative = sshUri.test(exact) ? decodeURIComponent(suffix) : suffix;
  const slash = relative.lastIndexOf("/");
  return {
    exact,
    needle: relative.slice(slash + 1, slash + 201),
    ...(slash >= 0 ? { directory: relative.slice(0, slash) } : {}),
    location,
  };
}

export function quickOpenFileLabel(path: string): string {
  if (!sshUri.test(path)) return path;
  try {
    return decodeURIComponent(new URL(path).pathname);
  } catch {
    return path;
  }
}
