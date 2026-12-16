import type { AgentEvent, CliToolActivity } from "@yomni/contracts";
import type { AcpToolFormat } from "./acp-tool-format";
import { codexReadPath } from "./codex-command-presentation";
import { CodexCollaboration } from "./codex-collaboration";
type ToolEvent = Extract<AgentEvent, { type: "external-tool" }>;

export function viewedImage(path: unknown): CliToolActivity | undefined {
  if (typeof path === "string" && /\.(?:png|jpe?g|jfif|gif|webp|bmp|avif|svg|ico)$/i.test(path))
    return { kind: "image-view", paths: [path] };
}

function codexActivity(item: Record<string, any>): CliToolActivity | undefined {
  if (item.type === "imageView") return viewedImage(item.path);
  if (item.type !== "mcpToolCall" || item.server !== "codex_app" || item.tool !== "update_running_summary") return;
  const labels: unknown = item.arguments?.labels;
  if (!Array.isArray(labels)) return;
  const [running, completed] = labels;
  if (typeof running === "string" && running.trim() && typeof completed === "string" && completed.trim())
    return { kind: "progress", runningLabel: running.trim(), completedLabel: completed.trim() };
}
export function codexTool(
  method: string,
  params: Record<string, any>,
  collaboration?: CodexCollaboration,
): ToolEvent | undefined {
  if (method === "item/fileChange/patchUpdated") {
    if (typeof params.itemId !== "string" || !Array.isArray(params.changes))
      return;
    return {
      type: "external-tool",
      id: params.itemId,
      name: "fileChange",
      executionOrigin: "codex-native",
      input: { changes: params.changes },
      status: "running",
    };
  }
  const item = params.item;
  if (
    !["item/started", "item/completed"].includes(method) ||
    !item?.id ||
    ![
      "commandExecution",
      "fileChange",
      "mcpToolCall",
      "dynamicToolCall",
      "webSearch",
      "imageView",
      "imageGeneration",
      "collabAgentToolCall",
    ].includes(item.type)
  )
    return;
  if (item.type === "collabAgentToolCall")
    return (collaboration ?? new CodexCollaboration()).accept(method,item);
  if (item.type === "imageGeneration")
    return {
      type: "external-tool",
      id: item.id,
      name: item.type,
      executionOrigin: "codex-native",
      input:
        typeof item.revisedPrompt === "string"
          ? { prompt: item.revisedPrompt.slice(0, 32000) }
          : {},
      status:
        method === "item/started"
          ? "running"
          : item.failure ||
              ["failed", "error", "cancelled"].includes(item.status)
            ? "failed"
            : "completed",
      output: method === "item/started" ? "" : "Codex image generation result",
    };
  // App Server may send only the top-level query, or several queries on the action.
  const webInput = item.type === "webSearch" ? {
    ...(item.action ?? {}),
    ...(typeof item.query === "string" && item.query.trim() ? { query: typeof item.action?.query === "string" && item.action.query.trim() || item.query.trim() } : {}),
  } : undefined;
  const commandAction =
    item.type === "commandExecution" && item.commandActions?.length === 1
      ? item.commandActions[0]?.command
      : undefined;
  const commandOutcome =
    item.type === "commandExecution" && method === "item/completed"
      ? codexCommandOutcome(item)
      : undefined;
  const output = String(
    item.aggregatedOutput ??
      (webInput && Array.isArray(item.results) ? JSON.stringify({ results: item.results }) : undefined) ??
      (item.type === "imageView" && typeof item.path === "string" ? item.path : undefined) ??
      item.result?.content
        ?.map((entry: { text?: string }) => entry.text ?? JSON.stringify(entry))
        .join("\n") ??
      item.contentItems?.map((entry: unknown) => JSON.stringify(entry)).join("\n") ??
      (item.result ? JSON.stringify(item.result) : (item.error?.message ?? item.error ?? "")),
  );
  const patchDeclined = method === "item/completed" && item.type === "fileChange" && item.status === "declined";
  const readPath = item.type === "commandExecution" && method === "item/completed" &&
    item.status === "completed" && !commandOutcome?.exitCode
    ? codexReadPath(item.commandActions, item.cwd) : undefined;
  const cliActivity: CliToolActivity | undefined = readPath
    ? { kind: "file-read", path: readPath } : codexActivity(item);
  return {
    type: "external-tool",
    id: item.id,
    executionOrigin:
      item.type === "mcpToolCall"
        ? "external-mcp"
        : item.type === "dynamicToolCall"
          ? "external-client"
          : "codex-native",
    name:
      item.type === "mcpToolCall"
        ? `${item.server ?? "mcp"}/${item.tool ?? "tool"}`
        : item.type === "dynamicToolCall"
          ? (item.tool ?? item.type)
          : item.type,
    ...(commandOutcome ? { commandOutcome } : {}),
    ...(cliActivity ? { cliActivity } : {}),
    input: item.command || (item.type === "commandExecution" && item.command === "")
      ? {
          command: item.command,
          ...(item.cwd ? { cwd: item.cwd } : {}),
          ...(typeof commandAction === "string" && commandAction.trim()
            ? { displayCommand: commandAction }
            : {}),
        }
      : (item.arguments ??
        (item.changes ? { changes: item.changes } : undefined) ??
        webInput ??
        item.action ??
        (item.type === "imageView" && typeof item.path === "string" ? { path: item.path } : undefined) ??
        (item.prompt ? { prompt: item.prompt } : undefined) ??
        {}),
    status:
      method === "item/started"
        ? "running"
        : ["failed", "declined", "error", "cancelled", "canceled"].includes(
              item.status,
            ) ||
            (commandOutcome?.exitCode !== undefined && commandOutcome.exitCode !== 0)
          ? "failed"
          : "completed",
    output: patchDeclined ? JSON.stringify({
      error: "PERMISSION_DENIED",
      reason: "user_rejected",
      ...(output ? { message: output } : {}),
    }) : output,
  };
}

/** An approval can be received before the native item/started notification. */
export function codexApprovalTool(method: string, params: Record<string, any>): ToolEvent | undefined {
  if (method !== "item/commandExecution/requestApproval" && method !== "item/fileChange/requestApproval") return;
  if (typeof params.itemId !== "string" || !params.itemId) return;
  const type = method === "item/commandExecution/requestApproval" ? "commandExecution" : "fileChange";
  return codexTool("item/started", { item: { ...params, id: params.itemId, type } });
}

function codexCommandOutcome(item: Record<string, unknown>): ToolEvent["commandOutcome"] {
  if (item.status === "declined") return { approvalDeclined: true };
  const { exitCode, durationMs } = item;
  const exit = typeof exitCode === "number" && Number.isSafeInteger(exitCode);
  const duration =
    typeof durationMs === "number" && Number.isSafeInteger(durationMs) && durationMs >= 0;
  if (exit || duration)
    return {
      ...(exit ? { exitCode } : {}),
      ...(duration ? { durationMs } : {}),
    };
}

export function acpTool(update: Record<string, any>, format?: AcpToolFormat): ToolEvent | undefined {
  if (
    !["tool_call", "tool_call_update"].includes(update.sessionUpdate) ||
    !update.toolCallId
  )
    return;
  if (format?.normalize) update = format.normalize(update);
  const blocks = Array.isArray(update.content) ? update.content.filter(Boolean) : [];
  const result = format?.result?.(update.status, update.rawOutput, blocks);
  const output = (result?.blocks ?? blocks)
    .map((item) => {
      if (item.type !== "diff" || typeof item.path !== "string") return item.content?.text;
      const path = format?.diffPath?.(item.path) ?? item.path;
      return `${path}\n${item.newText ?? ""}`;
    })
    .filter(Boolean)
    .join("\n");
  return {
    type: "external-tool",
    id: update.toolCallId,
    ...(result?.exitCode !== undefined ? { commandOutcome: { exitCode: result.exitCode } } : {}),
    name: update.title ?? update.kind ?? "tool",
    input: update.rawInput,
    status: update.status === "failed" || (result?.exitCode !== undefined && result.exitCode !== 0)
      ? "failed"
      : update.status === "completed" ? "completed" : "running",
    output,
  };
}
export function claudeTools(message: Record<string, any>): ToolEvent[] {
  if (!["assistant", "user"].includes(message.type)) return [];
  if (!Array.isArray(message.message?.content)) return [];
  return message.message.content.flatMap((block: any): ToolEvent[] => {
    if (block.type === "tool_use") {
      const cliActivity = block.name === "Read" ? viewedImage(block.input?.file_path) : undefined;
      return [
        {
          type: "external-tool",
          id: block.id,
          name: block.name,
          executionOrigin: claudeToolOrigin(block.name),
          input: block.input,
          ...(cliActivity ? { cliActivity } : {}),
          status: "running",
        },
      ];
    }
    if (block.type === "tool_result")
      return [
        {
          type: "external-tool",
          id: block.tool_use_id,
          name: "tool",
          status: block.is_error ? "failed" : "completed",
          output:
            typeof block.content === "string"
              ? block.content
              : JSON.stringify(block.content ?? []),
        },
      ];
    return [];
  });
}

export function claudeToolOrigin(name: unknown) {
  return typeof name === "string" && name.startsWith("mcp__")
    ? "external-mcp"
    : "claude-native";
}
