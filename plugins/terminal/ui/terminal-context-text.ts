import type { IBuffer, Terminal } from "@xterm/xterm";

const historyRows = 800;
const maxContextLength = 128_000;

function bufferText(buffer: IBuffer, firstRow: number, cols: number): string {
  const lines: string[] = [];
  let logical = "";
  for (let row = firstRow; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const next = buffer.getLine(row + 1);
    if (next?.isWrapped) {
      const edge = line.getCell(cols - 1);
      // xterm leaves an unwritten cell when a wide glyph wraps to the next row.
      const widePadding = next.getCell(0)?.getWidth() === 2 &&
        edge?.getWidth() === 1 && edge.getChars() === "";
      logical += line.translateToString(false, 0, widePadding ? cols - 1 : cols);
      continue;
    }
    lines.push((logical + line.translateToString(false, 0, cols)).trimEnd());
    logical = "";
  }
  while (lines.at(-1) === "") lines.pop();
  return lines.join("\n");
}

/** Copy the pane's readable output, including its visible TUI screen if active. */
export function terminalContextText(terminal: Pick<Terminal, "buffer" | "cols">): string {
  const { normal, alternate, active } = terminal.buffer;
  const history = bufferText(normal, Math.max(0, normal.baseY - historyRows), terminal.cols);
  const screen = active.type === "alternate" ? bufferText(alternate, 0, terminal.cols) : "";
  const text = history && screen ? `${history}\n${screen}` : history || screen;
  return text.slice(-maxContextLength).replace(/^[\udc00-\udfff]/, "");
}
