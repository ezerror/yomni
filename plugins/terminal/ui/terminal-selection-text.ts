/** Drop the common left padding of selected terminal cells, preserving relative indentation. */
export function trimTerminalSelection(selection: string): string {
  const lines = selection.split("\n");
  let padding = Infinity;
  for (const line of lines) {
    const firstContent = line.search(/[^ ]/);
    if (firstContent === -1 ||
      (firstContent === line.length - 1 && line.endsWith("\r"))) continue;
    padding = Math.min(padding, firstContent);
    if (padding === 0) return selection;
  }
  if (!Number.isFinite(padding)) return selection;
  return lines.map((line) => line.replace(/^ +/, (spaces) => spaces.slice(padding))).join("\n");
}
