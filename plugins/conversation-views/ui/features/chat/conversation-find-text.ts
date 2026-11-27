export function transcriptTextPattern(query: string, flags = "iu") {
  const literal = query
    .trim()
    .split(/\s+/u)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  return literal ? new RegExp(literal, flags) : undefined;
}

export const transcriptTextBlocks = new Set([
  "blockquote", "caption", "div", "h1", "h2", "h3", "h4", "h5", "h6",
  "li", "p", "pre", "td", "th",
]);
