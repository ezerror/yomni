import { WebLinksAddon } from "@xterm/addon-web-links";
import type { IBuffer, ILink, ITerminalAddon, Terminal } from "@xterm/xterm";
import { parseFileReference, type FileLocation } from "@yomni/ui/files";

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
type HttpLinkPointer = {
  hover(event: MouseEvent, uri: string, current?: () => boolean): void;
  leave(): void;
};

function readRow(buffer: IBuffer, index: number, allowFrame = false): Row | undefined {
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
  if (!text || (!allowFrame && verticalFrame.test(text))) return;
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
  pointer?: HttpLinkPointer,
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
    const current = () => parts.every(({ row }) => readRow(buffer, row.index)?.text === row.text);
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
          if (current()) activate(event, destination.url);
        },
        hover(event) { pointer?.hover(event, destination.url, current); },
        leave: pointer?.leave,
      },
    ];
  }
  return [];
}

/** Let xterm handle ordinary links and soft wraps through its existing provider. */
export function terminalHttpLinks(
  activate: ILink["activate"],
  pointer?: HttpLinkPointer,
): ITerminalAddon {
  const fallback = new WebLinksAddon(activate, {
    hover(event, uri) { pointer?.hover(event, uri); },
    leave: pointer?.leave,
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
          }, pointer);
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

export type TerminalLinkTarget =
  | { kind: "web"; url: string }
  | { kind: "file"; location: FileLocation };

export function terminalOscTarget(text: string): TerminalLinkTarget | undefined {
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      if (!url.username && !url.password) return { kind: "web", url: url.href };
    } catch {
      return;
    }
    return;
  }
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(text) && !/^file:/i.test(text)) return;
  const location = parseFileReference(text, { literalPath: true });
  if (location) return { kind: "file", location };
}

export function terminalOscDirectory(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "file:" || url.search || url.hash) return;
    // OSC 7's authority names the shell host, even for a local shell.
    const path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, "$1");
    if (/^(?:[a-z]:\/|\/)/i.test(path) && !/[\0\r\n]/.test(path)) return path;
  } catch {
    return;
  }
}

type FileCandidate = { text: string; start: number; end: number; location: FileLocation };

const fileLinkLocation = String.raw`(?::\d+(?::\d+)?(?:[-–]\d+(?::\d+)?)?|#L\d+(?:C\d+)?(?:[-–]L?\d+(?:C\d+)?)?)?`;
// A dotted directory can continue through spaces before its next separator.
const directoryContinuation = String.raw`[ \t]+[^\s.:"'\x60<>│┃║/\\]+(?:[ \t]+[^\s:"'\x60<>│┃║/\\]+)*[/\\]`;
const fileLinkTokens = new RegExp(
  String.raw`\[[^\]\r\n]+\]\(<?([^<>\r\n]+?)>?\)|(["'\x60])([^\r\n]+?)\2` +
    fileLinkLocation + String.raw`|(?:[a-z]:[\\/]|\.{1,2}[\\/]|~[\\/]|\/)[^"'\x60<>│┃║\r\n]*?\.[\p{L}\d_-]{1,24}` +
    fileLinkLocation + String.raw`(?=$|[\s),;!?])(?!` + directoryContinuation + String.raw`)|[^\s"'\x60<>│┃║]+`,
  "giu",
);

export function terminalFileCandidates(line: string): FileCandidate[] {
  const candidates: FileCandidate[] = [];
  // Read delimited paths before tokens so a space inside a quoted filename is preserved.
  for (const match of line.matchAll(fileLinkTokens)) {
    const raw = match[0];
    const text = match[1] ?? (match[2]
      ? match[3]! + raw.slice(match[3]!.length + 2)
      : raw.replace(/^[([{,;]+|[),;.!?]+$/g, "").replace(/:$/, ""));
    if (!text || text.length > 4096 || (text.includes("://") && !/^file:/i.test(text)))
      continue;
    if (!/^(?:file:|~[\\/]|[a-z]:[\\/]|[\\/]|\.{1,2}[\\/])/i.test(text) &&
      !/[\\/]|\.[\p{L}\d_+-]{1,24}(?::\d|#L\d|$)/iu.test(text)) continue;
    const location = parseFileReference(text, { literalPath: !match[1] });
    if (!location) continue;
    const start = match.index + (match[1] ? 0 : match[2] ? 1 : raw.indexOf(text));
    const end = match[1] ? match.index + raw.length : start + (match[2] ? raw.length - 1 : text.length);
    candidates.push({ text, start, end, location });
  }
  return candidates;
}

export function terminalFileLinks(
  terminal: Terminal,
  activate: (event: MouseEvent, target: TerminalLinkTarget, row: number) => void,
  pointer?: {
    hover(event: MouseEvent, target: TerminalLinkTarget, row: number, current: () => boolean): void;
    leave(): void;
  },
) {
  return terminal.registerLinkProvider({
    provideLinks(line, done) {
      const buffer = terminal.buffer.active;
      const target = line - 1;
      let first = target;
      let last = target;
      while (first > 0 && target - first < 32 && buffer.getLine(first)?.isWrapped)
        first--;
      while (last - first < 32 && buffer.getLine(last + 1)?.isWrapped)
        last++;
      const rows: { row: Row; offset: number }[] = [];
      let text = "";
      for (let index = first; index <= last; index++) {
        const row = readRow(buffer, index, true);
        if (!row) break;
        rows.push({ row, offset: text.length });
        text += row.text;
      }
      const entry = rows.find(({ row }) => row.index === target);
      if (!entry) return done(undefined);
      const links: ILink[] = [];
      for (const candidate of terminalFileCandidates(text)) {
        const start = Math.max(0, candidate.start - entry.offset);
        const end = Math.min(entry.row.text.length, candidate.end - entry.offset);
        if (start >= end) continue;
        const firstRow = rows.find(({ offset, row }) =>
          candidate.start >= offset && candidate.start < offset + row.text.length,
        )?.row.index ?? target;
        const file = { kind: "file" as const, location: candidate.location };
        const current = () => terminal.buffer.active === buffer &&
          rows.every(({ row }) => readRow(buffer, row.index, true)?.text === row.text);
        links.push({
          text: candidate.text,
          range: {
            start: { x: entry.row.cells[start]!.start + 1, y: line },
            end: { x: entry.row.cells[end - 1]!.end, y: line },
          },
          activate(event) {
            if (current()) activate(event, file, firstRow);
          },
          hover(event) { pointer?.hover(event, file, firstRow, current); },
          leave: pointer?.leave,
        });
      }
      done(links.length ? links : undefined);
    },
  });
}
