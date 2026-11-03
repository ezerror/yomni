/** Read only message content, excluding host controls and code-block chrome. */
export function messagePlainText(root: HTMLElement): string {
  const read = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (!(node instanceof HTMLElement)) return "";
    if (
      node.matches(
        "button, input, script, style, .markdown-code-bar, [aria-hidden=true]",
      )
    )
      return "";
    if (node.tagName === "BR") return "\n";
    if (node.tagName === "IMG") return node.getAttribute("alt") ?? "";
    if (node.tagName === "PRE") return `\n${node.textContent ?? ""}\n`;
    const text = Array.from(node.childNodes, read).join("");
    if (["TD", "TH"].includes(node.tagName)) return `${text}\t`;
    if (node.tagName === "TR") return `${text.trimEnd()}\n`;
    if (
      [
        "P",
        "H1",
        "H2",
        "H3",
        "H4",
        "H5",
        "H6",
        "BLOCKQUOTE",
        "UL",
        "OL",
        "TABLE",
      ].includes(node.tagName)
    )
      return `\n${text}\n`;
    if (node.tagName === "LI") return `${text.trim()}\n`;
    return text;
  };
  return read(root).trim();
}
