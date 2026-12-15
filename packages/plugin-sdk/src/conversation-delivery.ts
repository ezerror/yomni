import type { ConversationArtifact } from "@yomni/contracts";

export function officeDelivery(content: string, root?: string) {
  const artifacts: ConversationArtifact[] = [];
  const seen = new Set<string>();
  let fence = "";
  let removed = 0;
  const body = content
    .split(/\r?\n/)
    .flatMap((line) => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = "";
        return [line];
      }
      if (fence || !line.includes("](")) return [line];
      // Some providers emit <br>, <br/> or even </br> between file links.
      const lines = line.split(/<\s*\/?\s*br\s*\/?\s*>/i);
      const count = removed;
      const kept = lines.filter((line) => {
        if (!line.trim()) return false;
        const link =
          /^\s*(?:(?:[-*+]|\d+[.)])\s+)?\[([^\]]+)\]\((?:<([^<>]+)>|((?:(?!\]\()[^<>])+))\)\s*$/.exec(
            line,
          );
        if (!link) return true;
        let path = (link[2] ?? link[3]!).trim();
        try {
          path = decodeURIComponent(path);
        } catch {
          return true;
        }
        path = path
          .replaceAll("\\", "/")
          .replace(/^file:\/\/\/(?=[a-z]:\/)/i, "")
          .replace(/^file:\/\/\//i, "/");
        const prefix = root?.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
        if (root && path.startsWith(prefix)) path = path.slice(prefix.length);
        path = path.replace(/^\.\//, "");
        if (
          !path ||
          path.length > 4096 ||
          /[:?#\x00-\x1F]/.test(path) ||
          path
            .split("/")
            .some((part) => !part || part === "." || part === "..") ||
          !/\.[\p{L}\d]{1,16}$/u.test(path)
        )
          return true;
        if (!seen.has(path)) {
          // Display a filename rather than a model-supplied absolute path.
          const name = link[1]!.trim();
          artifacts.push({
            path,
            ...(!/[\\/]/.test(name) && name ? { title: name } : {}),
          });
          seen.add(path);
        }
        removed++;
        return false;
      });
      return removed === count ? [line] : kept;
    })
    .join("\n")
    .trim();
  return artifacts.length
    ? { artifacts, artifactBody: body, content }
    : { content };
}
