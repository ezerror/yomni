import type { ChatMessage, ConversationArtifact } from "@yomni/contracts";

const officeInstructions = [
  "Yomni office mode. Focus on the requested deliverables. Keep original input files intact unless the user asks to change them.",
  "For file tasks, create real editable files in the current workspace with available authorized tools. Verify each finished file. Do not claim a file exists if creation failed.",
  "Summarize the outcome in the user's language. For each final file you created or updated, append a separate Markdown link on its own line: [File name](<workspace-relative/path.ext>). These links are displayed as deliverable cards.",
  "Do not list scratch files, inputs, scripts or intermediate results unless requested. If the task only calls for an answer, just answer.",
].join("\n");

/** Transient guidance, never appended to the user's saved transcript. */
export function officeInput(
  messages: readonly ChatMessage[],
): readonly ChatMessage[] {
  let index = messages.length - 1;
  while (index >= 0 && messages[index]?.role !== "user") index--;
  if (index < 0) return messages;
  const result = messages.slice();
  const last = result[index]!;
  result[index] = {
    ...last,
    content: last.content + "\n\n" + officeInstructions,
  };
  return result;
}

export function officeDelivery(content: string, root?: string) {
  const artifacts: ConversationArtifact[] = [];
  const seen = new Set<string>();
  let fence = "";
  const body = content
    .split(/\r?\n/)
    .filter((line) => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = "";
        return true;
      }
      if (fence) return true;
      const link =
        /^\s*(?:[-*+]\s+)?\[([^\]]+)\]\((?:<([^<>]+)>|([^<>]+))\)\s*$/.exec(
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
      return false;
    })
    .join("\n")
    .trim();
  return artifacts.length
    ? { artifacts, artifactBody: body, content }
    : { content };
}
