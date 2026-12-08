/** Remove transcript metadata from the reading view while retaining the stored message. */
export function historyReadableMessage(text: string | undefined): string | undefined {
  if (!text) return;
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  const request = /^# Files mentioned by the user:[\s\S]*?^#{1,3}[ \t]+My request:[ \t]*/m;
  const wrapped = normalized.startsWith("# Files mentioned by the user:");
  if (wrapped && !request.test(normalized)) return;
  const imageTag = /<image\s+name=(?:"[^"\n]*"|\[Image #\d+\])\s+path="[^"\n]*"\s*\/?>(?:\s*<\/image>)?/g;
  const imagePrefix = /^(?:\[Image #\d+\]\s*)+/;
  let message = wrapped ? normalized.replace(request, "").trimStart() : normalized;
  if (wrapped || imagePrefix.test(message) && /<image\s+name=\[Image #\d+\]\s+path="/.test(message)) {
    message = message.replace(imageTag, "").replace(imagePrefix, "");
  }
  return message.replace(
    /^\s*<(environment_context|permissions instructions|codex_internal_context|goal_context|current_datetime|system-reminder|heartbeat)\b[^>]*>[\s\S]*?<\/\1\s*>[ \t]*(?=\n|$)/gim, "",
  ).trim() || undefined;
}

/** Convert transcript presentation to one line without changing the stored message. */
export function historyDisplayText(text: string | undefined): string | undefined {
  const message = historyReadableMessage(text);
  if (!message) return;
  const display = message
    .replace(/<(environment_context|permissions instructions|codex_internal_context|goal_context|current_datetime|system-reminder|heartbeat)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s+|[-*+]\s+)|^\s*[\x60~]{3,}[^\r\n]*$/gm, "")
    .replace(/!?\[([^\]\r\n]+)\]\([^\r\n)]+\)/g, "$1")
    .replace(/\*\*([^*\r\n]+)\*\*|__([^_\r\n]+)__|\x60([^\x60\r\n]+)\x60/g,
      (_match, emphasis: string | undefined, underline: string | undefined, code: string | undefined) =>
        emphasis ?? underline ?? code ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  return display || undefined;
}

export function clipHistoryText(text: string | undefined, limit: number): string | undefined {
  return text?.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
}
