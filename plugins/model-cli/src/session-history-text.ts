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

function displayBody(text: string | undefined) {
  return historyReadableMessage(text)?.replace(
    /<(environment_context|permissions instructions|codex_internal_context|goal_context|current_datetime|system-reminder|heartbeat)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "",
  );
}

/** Titles and search snippets still include the whole body, including code. */
export function historyDisplayText(text: string | undefined): string | undefined {
  const display = displayBody(text)
    ?.replace(/^\s{0,3}(?:#{1,6}\s+|>\s+|[-*+]\s+)|^\s*[\x60~]{3,}[^\r\n]*$/gm, "")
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

function previewWords(line: string) {
  return line
    .replace(/^(?:#{1,6}|>+|[*+-]|\d+[.)])\s+/, "")
    .replace(/^\[[ xX]\]\s+/, "")
    .replace(/!?\[([^\[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    // Keep file globs, arithmetic, and identifiers such as term_0 intact.
    .replace(/(?<![\p{L}\p{N}_*])(\*{1,3}|_{1,3}|~~)(?=[\p{L}\p{N}])(.{1,512}?)(?<=[^\s*/_])\1(?![\p{L}\p{N}_*])/gu, "$2")
    .replace(/\x60([^\x60]+)\x60/g, "$1")
    .replace(/\s+/g, " ").trim();
}

/** A compact transcript summary, separate from the unabridged message and search index. */
export function agentMessagePreviewLine(text: string) {
  const body = displayBody(text) ?? "";
  let fence: string | undefined;
  for (const [raw] of body.matchAll(/[^\n]+/g)) {
    const row = raw.trim();
    if (fence) {
      if (row.startsWith(fence) && /^[\x60]+$|^~+$/.test(row)) fence = undefined;
      continue;
    }
    fence = /^(?:\x60{3,}|~{3,})/.exec(row)?.[0];
    if (fence) continue;
    const words = previewWords(row);
    if (!/[\p{L}\p{N}]/u.test(words)) continue;
    const line = words.length > 200 ? clipHistoryText(words, 200)!.trimEnd() + "…" : words;
    return { line, more: line !== text.trim() || /(?:https?:\/\/|www\.)\S/i.test(line) };
  }
  return { line: "", more: !!body.trim() };
}
