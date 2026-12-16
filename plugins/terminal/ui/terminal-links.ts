import type { IBuffer, ILink, ITerminalAddon, Terminal } from "@xterm/xterm";
import { parseFileReference, type FileLocation } from "@yomni/ui/files";
import { terminalReferences, terminalReferenceTabId } from "../shared/terminal-reference";

const maxUrlLength = 2048;
const scheme = /(?<![\w])https?:\/\//gi;
const containsScheme = /https?:\/\//i;
const startsWithScheme = /^https?:\/\//i;
// Non-ASCII sentence and quotation marks delimit prose. Letters and punctuation
// used in paths, such as the middle dot, still belong to the URL.
const linkTerminator = /[\s"'!*(){}|\\^<>`\u3001\u3002\uFF0C\uFF0E\uFF01\uFF1F\uFF1A\uFF1B\uFF61\uFF64\u2025\u2026\u2014]|(?![\x00-\x7f])[\p{Ps}\p{Pe}\p{Pi}\p{Pf}]/u;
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
  writtenEnd: number;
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
  let writtenEnd = 0;
  for (let column = 0; column < line.length; column++) {
    line.getCell(column, cell);
    const width = cell.getWidth();
    if (!width) continue;
    const written = cell.getChars();
    if (written) writtenEnd = column + width;
    const chars = written || " ";
    text += chars;
    for (let i = 0; i < chars.length; i++)
      cells.push({ start: column, end: column + width });
  }
  text = text.trimEnd();
  if (!text || (!allowFrame && verticalFrame.test(text))) return;
  return {
    index,
    text,
    cells,
    writtenEnd,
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
  width: number,
) {
  if (next.wrapped) return next.padding === 0;
  if (
    next.padding !== leftPadding ||
    (rightPadding > 0 && (previous.writtenEnd !== width || previous.right >= width))
  )
    return false;
  const content = next.text.slice(leftPadding);
  const right = width - rightPadding;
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

function fragmentEnd(text: string, start: number) {
  const boundary = text.slice(start).search(linkTerminator);
  return boundary < 0 ? text.length : start + boundary;
}

function* httpCandidates(text: string) {
  const schemes = new RegExp(scheme);
  let match: RegExpExecArray | null;
  while ((match = schemes.exec(text))) {
    const end = fragmentEnd(text, schemes.lastIndex);
    schemes.lastIndex = end;
    yield { start: match.index, end };
  }
}

function linkDestination(value: string) {
  if (value.length > maxUrlLength || /^https?:\/\/\//i.test(value)) return;
  // Strip prose punctuation around a URL without removing its IPv6 host bracket.
  const hostEnd = /^https?:\/\/\[[\da-f:.]+\]/i.exec(value)?.[0].length ?? 0;
  const candidate = hostEnd
    ? value.slice(0, hostEnd) + value.slice(hostEnd).replace(/[:,.!?~\[\]]+$/u, "")
    : value.replace(/[:,.!?~\[\]]+$/u, "");
  try {
    const url = new URL(candidate);
    if ((url.protocol === "http:" || url.protocol === "https:") &&
        !url.username && !url.password)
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
  widths?: readonly number[],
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
    let startOffset: number | undefined;
    for (const match of httpCandidates(head.text)) {
      if (match.end === head.text.length) startOffset = match.start;
    }
    if (startOffset === undefined) continue;
    const continuation = read(start + 1);
    if (!continuation) continue;
    let leftPadding = continuation.padding;
    let rightPadding = head.right === head.width ? 0 : head.padding;
    let reflowWidth = 0;
    // A padded TUI line can itself soft-wrap when a side pane opens.
    // Only join the next hard line if the literal trailing spaces still
    // end at a known former grid edge. Blank, unwritten cells do not count.
    if (head.padding && continuation.wrapped && widths?.length) {
      let prefix = head.width;
      let last = continuation;
      while (last.index < start + maxRows) {
        const next = read(last.index + 1);
        if (!next?.wrapped) break;
        prefix += last.width;
        last = next;
      }
      const measured = prefix + last.writtenEnd;
      if (last.writtenEnd - last.right === head.padding && widths.includes(measured)) {
        reflowWidth = measured;
        leftPadding = rightPadding = head.padding;
      }
    }
    if (
      leftPadding &&
      (leftPadding < head.padding ||
        leftPadding > head.cells[startOffset]!.start)
    )
      continue;

    let value = "";
    let previous = head;
    let hardWrapped = false;
    let prefix = 0;
    const parts: LinkFragment[] = [];
    for (let index = start; index < start + maxRows; index++) {
      const row = read(index);
      if (
        !row ||
        (index !== start && !follows(previous, row, rightPadding, leftPadding,
          reflowWidth ? reflowWidth - prefix : previous.width))
      )
        break;
      const offset =
        index === start ? startOffset : row.wrapped ? 0 : leftPadding;
      const end = fragmentEnd(row.text, offset);
      const token = row.text.slice(offset, end);
      if (!token) break;
      parts.push({ row, offset, start: value.length, length: token.length });
      value += token;
      hardWrapped ||= index !== start && !row.wrapped;
      prefix = index !== start && row.wrapped ? prefix + previous.width : 0;
      previous = row;
      if (
        value.length > maxUrlLength ||
        end < row.text.length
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

/** Collect the logical line around an ordinary (possibly soft-wrapped) URL. */
function ordinaryLinks(
  buffer: IBuffer,
  lineNumber: number,
  activate: ILink["activate"],
  pointer?: HttpLinkPointer,
): ILink[] {
  const target = lineNumber - 1;
  const targetText = buffer.getLine(target)?.translateToString(true);
  if (!targetText) return [];

  const before: string[] = [];
  let first = target;
  let prefixLength = 0;
  if (!targetText.startsWith(" ")) {
    while (first > 0 && prefixLength < maxUrlLength && buffer.getLine(first)?.isWrapped) {
      const previous = buffer.getLine(first - 1)?.translateToString(true);
      if (!previous) break;
      first--;
      before.push(previous);
      prefixLength += previous.length;
      if (previous.includes(" ")) break;
    }
  }
  const lines = [...before.reverse(), targetText];
  let last = target;
  let suffixLength = 0;
  while (suffixLength < maxUrlLength) {
    const next = buffer.getLine(last + 1);
    const text = next?.isWrapped ? next.translateToString(true) : "";
    if (!text) break;
    last++;
    lines.push(text);
    suffixLength += text.length;
    if (text.includes(" ")) break;
  }
  const logical = lines.join("");
  if (!containsScheme.test(logical)) return [];

  let offset = 0;
  const offsets = lines.map((text) => {
    const start = offset;
    offset += text.length;
    return start;
  });
  let head = 0;
  const links: ILink[] = [];
  for (const candidate of httpCandidates(logical)) {
    if (candidate.start >= prefixLength + targetText.length) break;
    if (candidate.end <= prefixLength) continue;
    const destination = linkDestination(logical.slice(candidate.start, candidate.end));
    if (!destination) continue;
    const end = candidate.start + destination.length;
    if (end <= prefixLength) continue;
    while (head + 1 < offsets.length && offsets[head + 1]! <= candidate.start) head++;
    let tail = head;
    while (tail + 1 < offsets.length && offsets[tail + 1]! < end) tail++;
    const startCell = readRow(buffer, first + head, true)?.cells[candidate.start - offsets[head]!];
    const endCell = readRow(buffer, first + tail, true)?.cells[end - offsets[tail]! - 1];
    if (!startCell || !endCell) continue;
    links.push({
      text: destination.url,
      range: {
        start: { x: startCell.start + 1, y: first + head + 1 },
        end: { x: endCell.end, y: first + tail + 1 },
      },
      activate(event) { activate(event, destination.url); },
      hover(event) { pointer?.hover(event, destination.url); },
      leave: pointer?.leave,
    });
  }
  return links;
}

export function terminalHttpLinks(
  activate: ILink["activate"],
  pointer?: HttpLinkPointer,
): ITerminalAddon {
  const providers: ReturnType<Terminal["registerLinkProvider"]>[] = [];
  return {
    activate(terminal) {
      const widths: number[] = [];
      // Remember only grids on which the shell wrote text. An animated
      // layout can pass through many intermediate widths without output.
      const parsed = terminal.onWriteParsed?.(() => {
        if (terminal.cols === widths[0]) return;
        widths.unshift(terminal.cols);
        if (widths.length > 8) widths.pop();
      });
      if (parsed) providers.push(parsed);
      for (const findLinks of [edgeLinks, ordinaryLinks])
        providers.push(terminal.registerLinkProvider({
          provideLinks: (line, done) => {
            const buffer = terminal.buffer.active;
            const links = findLinks(buffer, line, (event, uri) => {
              if (terminal.buffer.active === buffer) activate(event, uri);
            }, pointer, widths);
            done(links.length ? links : undefined);
          },
        }));
    },
    dispose() {
      for (const provider of providers.splice(0)) provider.dispose();
    },
  };
}

export type TerminalLinkTarget =
  | { kind: "web"; url: string }
  | { kind: "terminal"; reference: string }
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
  if (terminalReferenceTabId(text)) return { kind: "terminal", reference: text };
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(text) && !/^file:/i.test(text)) return;
  const location = parseFileReference(text, { literalPath: true });
  if (location) return { kind: "file", location };
}

export { terminalOscDirectory } from "../shared/terminal-osc-directory";

type FileCandidate = { text: string; start: number; end: number; location: FileLocation };

const fileLinkLocation = String.raw`(?::\d+(?::\d+)?(?:[-–]\d+(?::\d+)?)?|#L\d+(?:C\d+)?(?:[-–]L?\d+(?:C\d+)?)?)?`;
// A dotted directory can continue through spaces before its next separator.
const directoryWord = String.raw`(?!\.{1,2}[/\\])[^\s:,"'\x60<>│┃║/\\;!?()[\]{}]+`;
const directoryContinuation = String.raw`(?:[ \t]+` + directoryWord + String.raw`)+[/\\]`;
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

function* terminalOutputCandidates(text: string) {
  const files = terminalFileCandidates(text);
  for (const file of files) {
    yield { ...file, target: { kind: "file", location: file.location } as const };
  }
  for (const { reference, start, end } of terminalReferences(text)) {
    if (files.some((file) => file.start < end && file.end > start)) continue;
    yield { text: reference, start, end, target: { kind: "terminal", reference } as const };
  }
}

export function terminalOutputLinks(
  terminal: Terminal,
  activate: (event: MouseEvent, target: TerminalLinkTarget, row: number, column: number) => void,
  pointer?: {
    hover(event: MouseEvent, target: TerminalLinkTarget, row: number, current: () => boolean, column: number): void;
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
      const current = () => terminal.buffer.active === buffer &&
        rows.every(({ row }) => readRow(buffer, row.index, true)?.text === row.text);
      for (const candidate of terminalOutputCandidates(text)) {
        const start = Math.max(0, candidate.start - entry.offset);
        const end = Math.min(entry.row.text.length, candidate.end - entry.offset);
        if (start >= end) continue;
        const first = rows.find(({ offset, row }) =>
          candidate.start >= offset && candidate.start < offset + row.text.length,
        ) ?? entry;
        const firstRow = first.row.index;
        const firstColumn = first.row.cells[candidate.start - first.offset]?.start ?? 0;
        links.push({
          text: candidate.text,
          range: {
            start: { x: entry.row.cells[start]!.start + 1, y: line },
            end: { x: entry.row.cells[end - 1]!.end, y: line },
          },
          activate(event) {
            if (current()) activate(event, candidate.target, firstRow, firstColumn);
          },
          hover(event) { pointer?.hover(event, candidate.target, firstRow, current, firstColumn); },
          leave: pointer?.leave,
        });
      }
      done(links.length ? links : undefined);
    },
  });
}
