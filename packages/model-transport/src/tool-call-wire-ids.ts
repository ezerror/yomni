import { createHash } from "node:crypto";
import type { ModelInferenceMessage as ChatMessage } from "@yomni/contracts/model-inference";

/** Transport aliases never replace the opaque IDs retained in Yomni history. */
export function toolCallWireIds(
  messages: readonly ChatMessage[],
  maxLength: 40 | 64 = 64,
  preserveResponsesItems = false,
): (id: string) => string {
  const legalId = (id: string) =>
    (/^[a-zA-Z0-9_-]+$/.test(id) && id.length <= maxLength) ||
    (preserveResponsesItems &&
      /^[a-zA-Z0-9_-]{1,64}\|(?:fc|ctc)_[a-zA-Z0-9_-]{1,61}$/.test(id));
  const originals = new Set<string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) originals.add(call.id);
    if (message.toolCallId) originals.add(message.toolCallId);
    for (const block of message.modelBlocks ?? []) {
      if (block.type === "tool_use" && typeof block.id === "string")
        originals.add(block.id);
      if (block.type === "tool_result" && typeof block.tool_use_id === "string")
        originals.add(block.tool_use_id);
    }
  }
  const aliases = new Map<string, string>();
  const reserved = new Set(originals);
  if (preserveResponsesItems)
    for (const id of originals) reserved.add(id.split("|")[0]!);
  const resolve = (id: string): string => {
    if (legalId(id)) return id;
    const existing = aliases.get(id);
    if (existing) return existing;
    let attempt = 0;
    let alias: string;
    do {
      const seed = attempt === 0 ? id : JSON.stringify([id, attempt]);
      attempt++;
      alias = `call_${createHash("sha256")
        .update(seed)
        .digest("base64url")
        .slice(0, maxLength - 5)}`;
    } while (reserved.has(alias));
    aliases.set(id, alias);
    reserved.add(alias);
    return alias;
  };
  // Reserve existing legal IDs and allocate aliases in a stable order, including
  // distinct Responses items that happen to share the same call_id prefix.
  [...originals].sort().forEach(resolve);
  return resolve;
}
