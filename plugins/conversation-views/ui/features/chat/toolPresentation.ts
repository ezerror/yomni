import type {
  ChatMessage,
  ToolCall,
  ToolDefinition,
  ToolPresentation,
} from "@yomni/contracts";
import { nativeFileChanges } from "./codex-file-changes";
export function parsedResult(message?: ChatMessage): unknown {
  if (!message) return undefined;
  try {
    return JSON.parse(message.content);
  } catch {
    return message.content;
  }
}

export function toolPlainText(value: unknown): string | undefined {
  if (typeof value === "string") return value || undefined;
  if (projectField(value, "structuredContent") !== undefined || projectField(value, "isError") === true)
    return undefined;
  const content: unknown = Array.isArray(value) ? value : projectField(value, "content");
  if (!Array.isArray(content)) return undefined;
  const texts = content.map((item) => projectField(item, "type") === "text" ? projectField(item, "text") : undefined);
  return texts.every((text) => typeof text === "string") ? texts.join("\n") || undefined : undefined;
}

export function projectField(value: unknown, path: string): unknown {
  if (path === "$") return value;
  return path
    .split(".")
    .reduce<unknown>(
      (current, key) =>
        current &&
        typeof current === "object" &&
        Object.prototype.hasOwnProperty.call(current, key)
          ? (current as Record<string, unknown>)[key]
          : undefined,
      value,
    );
}
export function toolMetric(
  value: unknown,
  presentation?: ToolPresentation,
  zh = true,
): string {
  for (const spec of presentation?.metrics ?? []) {
    const field = projectField(value, spec.path);
    const count =
      spec.format === "count"
        ? Array.isArray(field)
          ? field.length
          : undefined
        : spec.format === "chars"
          ? typeof field === "string"
            ? Array.from(field).length
            : undefined
          : typeof field === "number"
            ? field
            : undefined;
    if (count === undefined || !Number.isFinite(count)) continue;
    return spec.format === "ms"
      ? `${(count / 1000).toFixed(1)} s`
      : `${count.toLocaleString(zh ? "zh-CN" : "en-US")} ${zh ? spec.label : (spec.labelEn ?? spec.label)}`;
  }
  return "";
}
/** All projections are data-driven; plugin names never determine host rendering. */
export function toolTarget(
  call: ToolCall,
  message?: ChatMessage,
  presentation?: ToolPresentation,
): string {
  const description = projectField(call.input, "description");
  if (typeof description === "string" && description.trim())
    return compact(description, "description");
  const result = parsedResult(message);
  for (const key of ["url", "path", "title"]) {
    const value = projectField(result, key);
    if (typeof value === "string" && value.trim()) return compact(value, key);
  }
  for (const key of presentation?.targets ?? [
    "path",
    "filePath",
    "query",
    "command",
    "url",
    "action",
  ]) {
    const value = projectField(call.input, key);
    if (typeof value === "string" && value.trim()) return compact(value, key);
  }
  return "";
}
function compact(value: string, key: string) {
  if (key === "url") {
    try {
      const url = new URL(value);
      return url.hostname + (url.pathname === "/" ? "" : url.pathname);
    } catch {}
  }
  return value;
}
export function toolResult(message?: ChatMessage): {
  failed: boolean;
  preview: string;
  approvalDeclined?: true;
  mcpOutcome?: "server-error" | "invalid-output" | "unavailable";
} {
  const value = parsedResult(message);
  if (message?.commandOutcome?.approvalDeclined ||
      (projectField(value, "error") === "PERMISSION_DENIED" &&
       projectField(value, "reason") === "user_rejected"))
    return { failed: true, preview: "PERMISSION_DENIED", approvalDeclined: true };
  const mcpOutcome = projectField(value, "mcpOutcome");
  if (mcpOutcome === "server-error" || mcpOutcome === "invalid-output") {
    const content = projectField(value, "content");
    const preview = Array.isArray(content)
      ? content.map((item) => projectField(item, "type") === "text"
          ? projectField(item, "text") : undefined)
          .filter((item): item is string => typeof item === "string").join("\n")
      : "";
    return { failed: true, preview, mcpOutcome };
  }
  const error = projectField(value, "error");
  if ((typeof error === "string" && error.includes("MCP_RESULT_UNAVAILABLE:")) ||
      (typeof value === "string" && value.includes("MCP_RESULT_UNAVAILABLE:"))) {
    return { failed: true, preview: "", mcpOutcome: "unavailable" };
  }
  if (message?.outcome === "failed")
    return { failed: true, preview: message.content };
  if (value && typeof value === "object" && "error" in value)
    return { failed: true, preview: String(value.error) };
  return { failed: false, preview: message?.content ?? "" };
}
export function indexToolResults(
  messages: readonly ChatMessage[],
): Map<string, ChatMessage> {
  return new Map(
    messages
      .filter((item) => item.role === "tool" && item.toolCallId)
      .map((item) => [item.toolCallId!, item]),
  );
}

export function toolFilePaths(
  calls: readonly ToolCall[],
  results: ReadonlyMap<string, ChatMessage>,
  definitions: readonly ToolDefinition[] | undefined,
): string[] {
  const editTools = new Map(
    definitions?.filter((tool) => tool.presentation?.kind === "edit")
      .map((tool) => [tool.id, tool.presentation]),
  );
  return calls.flatMap((call) => {
    const native = nativeFileChanges(call, results.get(call.id));
    if (native.length) return native.flatMap((file) => file.path ? [file.path] : []);
    const presentation = editTools.get(call.name.replace(/-/g, "_"));
    if (!presentation) return [];
    const result = parsedResult(results.get(call.id));
    const changes = projectField(result, "changes") ?? projectField(result, "files");
    const files = Array.isArray(changes) ? changes : [result];
    const paths = files.flatMap((file) => {
      const path = projectField(file, "path");
      return typeof path === "string" && path ? [path] : [];
    });
    if (paths.length) return paths;
    for (const key of presentation.targets ?? ["path", "filePath"]) {
      const path = projectField(call.input, key);
      if (typeof path === "string" && path) return [path];
    }
    return [];
  });
}
