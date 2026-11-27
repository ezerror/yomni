import type { ChatMessage, ToolCall } from "@yomni/contracts";
import { resolveToolExecutionState } from "@yomni/ui/tool-execution";
import { isNativeCommandTool } from "./commandDisplay";
import { parsedResult, toolResult } from "./toolPresentation";

export function processToolState(
  call: ToolCall,
  message: ChatMessage | undefined,
  running = false,
) {
  if (!message) return running ? "running" : "interrupted";
  if (message.outcome === "cancelled") return "interrupted";
  if (message.outcome === "failed") return "failed";
  // Native command stdout may itself contain JSON with an "error" field.
  if (isNativeCommandTool(call.name)) return "done";
  if (toolResult(message).failed) return "failed";
  return resolveToolExecutionState(
    call.name,
    "done",
    call.name === "terminal_execute" ? parsedResult(message) : undefined,
  );
}

export function failedToolIds(
  calls: readonly ToolCall[],
  results?: ReadonlyMap<string, ChatMessage>,
): readonly string[] {
  if (!results?.size) return [];
  const failed = new Set<string>();
  for (const call of calls)
    if (processToolState(call, results.get(call.id)) === "failed")
      failed.add(call.id);
  return [...failed];
}
