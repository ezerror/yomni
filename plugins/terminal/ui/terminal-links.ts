import { WebLinksAddon } from "@xterm/addon-web-links";
import type { IBuffer, ILink, ITerminalAddon, Terminal } from "@xterm/xterm";

const maxUrlLength = 2048;
const scheme = /(?<![\w])https?:\/\//gi;
const containsScheme = /https?:\/\//i;
const startsWithScheme = /^https?:\/\//i;
const fragment = /^[^\s"'!*(){}|\\^<>`]+/u;
const verticalFrame = /[│┃║╎╏┆┇┊┋|]/u;
const label = /^[^\s:][^:]*:\s/u;
const shortLabel = /^(?:[^\s:][^:]*:|HTTP\/\d(?:\.\d)?:\d{3})$/iu;

type CellRange = { start: number; end: number };
type Row = {
  index: number;
  text: string;
  padding: number;
  right: number;
  width: number;
  wrapped: boolean;
  writtenPadding: boolean;
  cells: CellRange[];
};
type LinkFragment = { row: Row; offset: number; start: number; length: number };

function readRow(buffer: IBuffer, index: number): Row | undefined {
  const line = buffer.getLine(index);
  if (!line) return;
  const cell = buffer.getNullCell();
  const cells: CellRange[] = [];
  let text = "";
  for (let column = 0; column < line.length; column++) {
    line.getCell(column, cell);
    const width = cell.getWidth();
    if (!width) continue;
    const chars = cell.getChars() || " ";
    text += chars;
    for (let i = 0; i < chars.length; i++)
      cells.push({ start: column, end: column + width });
  }
  const writtenPadding = cell.getChars() === " ";
  text = text.trimEnd();
  if (!text || verticalFrame.test(text)) return;
  return {
    index,
    text,
    cells,
    writtenPadding,
    padding: text.length - text.trimStart().length,
    right: cells[text.length - 1]!.end,
    width: line.length,
    wrapped: line.isWrapped,
  };
}

function follows(
  previous: Row,
  next: Row,
  rightPadding: number,
  leftPadding: number,
) {
  if (next.wrapped) return next.padding === 0;
  if (
    next.padding !== leftPadding ||
    (rightPadding > 0 && !previous.writtenPadding)
  )
    return false;
  const content = next.text.slice(leftPadding);
  const right = previous.width - rightPadding;
  if (
    startsWithScheme.test(content) ||
    label.test(content) ||
    (shortLabel.test(content) && next.right < next.width - rightPadding)
  )
    return false;
  const cell = next.cells[leftPadding];
  return (
    previous.right === right ||
    (previous.right === right - 1 && !!cell && cell.end - cell.start > 1)
  );
}

function linkDestination(value: string) {
  // Keep the closing bracket of a bare IPv6 authority.
  const ipv6 = /^https?:\/\/\[[\da-f:.]+\]$/i.test(value);
  const candidate = ipv6 ? value : value.replace(/[:,.!?~\[\]]+$/u, "");
  try {
    const url = new URL(candidate);
    if (url.protocol === "http:" || url.protocol === "https:")
      return { url: url.href, length: candidate.length };
  } catch {
    return undefined;
  }
}

function edgeLinks(
  buffer: IBuffer,
  lineNumber: number,
  activate: ILink["activate"],
): ILink[] {
  const target = lineNumber - 1;
  const line = buffer.getLine(target);
  const text = line?.translateToString(true);
  if (!line || !text || verticalFrame.test(text)) return [];
  const padding = text.length - text.trimStart().length;
  const width = Math.max(2, line.length - 2 * padding);
  const maxRows = Math.ceil(maxUrlLength / Math.max(1, Math.floor(width / 2))) + 2;
  const rows = new Map<number, Row | undefined>();
  const read = (i: number) => {
    if (!rows.has(i)) rows.set(i, readRow(buffer, i));
    return rows.get(i);
  };
  for (let start = target; start >= Math.max(0, target - maxRows); start--) {
    // Pointer motion often crosses rows without any URL. Only allocate column
    // maps for candidate links and their continuations.
    const candidate = buffer.getLine(start)?.translateToString(true);
    if (!candidate || verticalFrame.test(candidate)) break;
    if (!containsScheme.test(candidate)) continue;
    const head = read(start);
    if (!head) break;
    const headText = head.text.match(/\S+$/u)?.[0];
    if (!headText) continue;
    const match = [...headText.matchAll(scheme)].at(0);
    if (!match) continue;
    const startOffset = head.text.length - headText.length + match.index;
    const continuation = read(start + 1);
    if (!continuation) continue;
    const leftPadding = continuation.padding;
    const rightPadding = head.right === head.width ? 0 : head.padding;
    if (
      leftPadding &&
      (leftPadding < head.padding ||
        leftPadding > head.cells[startOffset]!.start)
    )
      continue;

    let value = "";
    let previous = head;
    let hardWrapped = false;
    const parts: LinkFragment[] = [];
    for (let index = start; index < start + maxRows; index++) {
      const row = read(index);
      if (
        !row ||
        (index !== start && !follows(previous, row, rightPadding, leftPadding))
      )
        break;
      const offset =
        index === start ? startOffset : row.wrapped ? 0 : leftPadding;
      const token = fragment.exec(row.text.slice(offset))?.[0];
      if (!token) break;
      parts.push({ row, offset, start: value.length, length: token.length });
      value += token;
      hardWrapped ||= index !== start && !row.wrapped;
      previous = row;
      if (
        value.length > maxUrlLength ||
        offset + token.length < row.text.length
      )
        break;
    }
    const part = parts.find(({ row }) => row.index === target);
    if (
      !part ||
      parts.length < 2 ||
      !hardWrapped ||
      value.length > maxUrlLength
    )
      continue;
    const destination = linkDestination(value);
    if (!destination || destination.length <= part.start) continue;
    const length = Math.min(part.length, destination.length - part.start);
    return [
      {
        text: destination.url,
        range: {
          start: { x: part.row.cells[part.offset]!.start + 1, y: lineNumber },
          end: {
            x: part.row.cells[part.offset + length - 1]!.end,
            y: lineNumber,
          },
        },
        activate(event) {
          if (
            parts.every(
              ({ row }) => readRow(buffer, row.index)?.text === row.text,
            )
          )
            activate(event, destination.url);
        },
      },
    ];
  }
  return [];
}

/** Let xterm handle ordinary links and soft wraps through its existing provider. */
export function terminalHttpLinks(activate: ILink["activate"]): ITerminalAddon {
  const fallback = new WebLinksAddon(activate, {
    urlRegex:
      /(?<![\w])https?:\/\/[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/i,
  });
  let registered: ReturnType<Terminal["registerLinkProvider"]> | undefined;
  return {
    activate(terminal) {
      registered = terminal.registerLinkProvider({
        provideLinks: (line, done) => {
          const buffer = terminal.buffer.active;
          const links = edgeLinks(buffer, line, (event, uri) => {
            if (terminal.buffer.active === buffer) activate(event, uri);
          });
          done(links.length ? links : undefined);
        },
      });
      fallback.activate(terminal);
    },
    dispose() {
      registered?.dispose();
      fallback.dispose();
    },
  };
}
