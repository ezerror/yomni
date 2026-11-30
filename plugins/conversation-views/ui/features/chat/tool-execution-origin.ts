import type { ChatMessage, ToolCall } from "@yomni/contracts";
import { TOOL_CALL_NAME, TOOL_SEARCH_NAME } from "@yomni/contracts/agent-tools";

const legacyCodexItems = new Set([
  "cli.commandExecution",
  "cli.fileChange",
  "cli.webSearch",
  "cli.imageGeneration",
  "cli.collabAgentToolCall",
]);

export function toolExecutionOrigin(
  call: ToolCall,
  registered: boolean,
  result?: ChatMessage,
): "codex" | "claude" | "yomni" | undefined {
  if (call.executionOrigin) {
    if (call.executionOrigin === "yomni-plugin") return "yomni";
    if (call.executionOrigin === "claude-native") return "claude";
    return call.executionOrigin === "codex-native" ? "codex" : undefined;
  }
  // Older Codex records used ordered activity and the original App Server item names.
  if (call.activityOrder !== undefined && legacyCodexItems.has(call.name))
    return "codex";
  if (
    result?.toolProvenance ||
    call.name === TOOL_SEARCH_NAME ||
    call.name === TOOL_CALL_NAME ||
    (registered && !call.name.startsWith("cli."))
  )
    return "yomni";
}
