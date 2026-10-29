// Adapted from MIT Octop gateway 1.0.0 qq/stream_blocks.py, Copyright (c) 2026 Octop.
const fence = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const heading = /^ {0,3}#{1,6}(?:\s|$)/;
const rule =
  /^ {0,3}(?:(?:\*(?:\s*\*){2,})|(?:-(?:\s*-){2,})|(?:_(?:\s*_){2,}))\s*$/;
const list = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:\s+|$)/;
const quote = /^ {0,3}>/;
const indent = /^(?: {4,}|\t)/;
const thematic = (line: string) => !line.includes("|") && rule.test(line);
const row = (line: string) =>
  line.trim().includes("|") && !heading.test(line.trim());
const separator = (line: string) =>
  line.includes("|") &&
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .every((cell) => /^:?-+:?$/.test(cell.trim()));
const block = (line: string) =>
  !line.trim() ||
  fence.test(line) ||
  heading.test(line) ||
  thematic(line) ||
  list.test(line) ||
  quote.test(line);

/** Only complete Markdown blocks may become QQ's immutable stream prefix. */
export function stableMarkdownPrefix(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n").slice(0, -1);
  let index = 0,
    stable = 0;
  while (index < lines.length) {
    const line = lines[index];
    const match = fence.exec(line);
    if (!line.trim() || heading.test(line) || thematic(line)) {
      stable = ++index;
      continue;
    }
    if (match) {
      const marker = match[2][0],
        size = match[2].length;
      const close = lines.findIndex(
        (value, position) =>
          position > index &&
          new RegExp(
            `^ {0,3}${marker === "`" ? "`" : "~"}{${size},}\\s*$`,
          ).test(value),
      );
      if (close < 0) break;
      stable = index = close + 1;
      continue;
    }
    if (row(line) && !separator(line)) {
      if (index + 1 >= lines.length) break;
      if (separator(lines[index + 1])) {
        if (
          index + 2 >= lines.length ||
          !row(lines[index + 2]) ||
          separator(lines[index + 2])
        )
          break;
        index += 3;
        while (
          index < lines.length &&
          row(lines[index]) &&
          !separator(lines[index])
        )
          index++;
        stable = index;
        continue;
      }
    }
    if (list.test(line) || quote.test(line) || indent.test(line)) {
      const mode = list.test(line)
        ? "list"
        : quote.test(line)
          ? "quote"
          : "indent";
      index++;
      while (index < lines.length) {
        const next = lines[index];
        if (mode === "indent") {
          if (
            !next.trim() &&
            index + 1 < lines.length &&
            !indent.test(lines[index + 1])
          )
            break;
          if (next.trim() && !indent.test(next)) break;
        } else {
          if (!next.trim()) break;
          if (
            mode === "list" &&
            ((block(next) && !indent.test(next)) || list.test(next))
          )
            break;
          if (
            !(mode === "quote" && quote.test(next)) &&
            !next.startsWith(mode === "quote" ? "  " : " ") &&
            !next.startsWith("\t")
          )
            break;
        }
        index++;
      }
      stable = index;
      continue;
    }
    let end = index + 1;
    while (end < lines.length && !block(lines[end])) {
      if (
        row(lines[end]) &&
        (end + 1 >= lines.length || separator(lines[end + 1]))
      )
        break;
      end++;
    }
    if (end >= lines.length) break;
    stable = index = !lines[end].trim() ? end + 1 : end;
  }
  return stable ? lines.slice(0, stable).join("\n") + "\n" : "";
}

export function stripThinkTags(text: string): string {
  let result = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const close = result.toLowerCase().lastIndexOf("</think>");
  if (close >= 0) result = result.slice(close + 8);
  return result.replace(/<think>[\s\S]*$/gi, "");
}
export function extractThinkBlocks(text: string): string {
  return [...text.matchAll(/<think>([\s\S]*?)<\/think>/gi)]
    .map((match) => match[1])
    .join("\n");
}
export function reconcileStreamText(
  accepted: string,
  incoming: string,
): string {
  if (!accepted) return incoming;
  const continues = (left: string, right: string) =>
    right.startsWith(left) ||
    (!left.trim()
      ? false
      : /^[\r\n]/.test(left) && !/^[\r\n]/.test(right)
        ? false
        : right
            .replace(/\s+/g, " ")
            .trim()
            .startsWith(left.replace(/\s+/g, " ").trim()));
  if (continues(accepted, incoming)) return incoming;
  if (continues(incoming, accepted)) return accepted;
  let common = 0;
  while (
    common < Math.min(accepted.length, incoming.length) &&
    accepted[common] === incoming[common]
  )
    common++;
  return accepted + incoming.slice(common);
}
