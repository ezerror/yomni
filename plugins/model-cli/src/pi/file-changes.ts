import type { ChatMessage, ToolCall } from "@yomni/contracts";
import type { RpcRecord } from "./native-process";

function previewableWrite(text: unknown): text is string {
  if (typeof text !== "string" || text.length > 65_536) return false;
  let breaks = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 && ++breaks > 16_384) return false;
  }
  return true;
}

// Pi can close concurrent tools out of order. Pair only within the current
// assistant turn and leave the original call and model-visible text intact.
export class PiFileChanges {
  private readonly open = new Map<string, { call: ToolCall; failed?: boolean; patch?: string }>();

  begin(calls?: readonly ToolCall[]) {
    this.open.clear();
    for (const call of calls ?? []) {
      if (call.id && (call.name === "edit" || call.name === "write"))
        this.open.set(call.id, { call });
    }
  }

  finished(event: RpcRecord) {
    const item = this.open.get(event.toolCallId);
    if (!item) return;
    if (item.call.name !== event.toolName || event.isError || event.result?.isError)
      item.failed = true;
    const patch = event.result?.details?.patch;
    if (typeof patch === "string" && patch) item.patch = patch;
  }

  result(message: ChatMessage, native: RpcRecord): ChatMessage {
    if (!message.toolCallId) return message;
    const item = this.open.get(message.toolCallId);
    this.open.delete(message.toolCallId);
    if (!item || item.failed || message.outcome !== "completed" || native.isError ||
        message.toolProvenance || native.toolName !== item.call.name) return message;
    const input = item.call.input as { path?: unknown; content?: unknown } | undefined;
    const path = input?.path;
    if (typeof path !== "string" || !path.trim()) return message;
    if (item.call.name === "write") {
      const text = input?.content;
      return previewableWrite(text)
        ? { ...message, toolFileChange: { path, after: text } }
        : message;
    }
    const patch = native.details?.patch ?? item.patch;
    return typeof patch === "string" && patch.trim()
      ? { ...message, toolFileChange: { path, patch } }
      : message;
  }
}
