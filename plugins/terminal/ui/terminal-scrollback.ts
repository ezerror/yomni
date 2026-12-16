import type { Terminal } from "@xterm/xterm";
import type { TerminalReplayFrame } from "@yomni/contracts";

/** Replay the original VT bytes, applying the user's clear at its stream position. */
export function createTerminalScrollback(
  terminal: Pick<Terminal, "write">,
  clearDisplay: () => void,
) {
  let clearOffsets: readonly number[] = [];
  let nextClear = 0;
  let scheduledThrough = -1;

  return {
    remember(offsets: readonly number[]) {
      clearOffsets = offsets;
      nextClear = clearOffsets.findIndex((offset) => offset > scheduledThrough);
      if (nextClear === -1) nextClear = clearOffsets.length;
    },
    replay() {
      nextClear = 0;
      scheduledThrough = -1;
    },
    write(data: string, end: number, parsed: () => void) {
      // Offsets count the original text in UTF-16 units. A replay's retained
      // escape prefix sits to the left of its retained offsets.
      let from = 0;
      for (let offset = clearOffsets[nextClear]; offset !== undefined && offset <= end; offset = clearOffsets[++nextClear]) {
        const split = Math.max(0, data.length - (end - offset));
        terminal.write(data.slice(from, split), clearDisplay);
        from = split;
        scheduledThrough = offset;
      }
      terminal.write(data.slice(from), parsed);
    },
  };
}

// VT cannot address cells outside the viewport. Use the same optional
// xterm 6 buffer as savedY, and leave other renderers on the VT fallback.
interface ReplayCell {
  bg: number;
  extended: { ext: number; urlId: number };
  setFromCharData(data: [number, string, number, number]): void;
}
interface ReplayCore {
  _bufferService?: {
    buffers?: { normal?: { lines: {
      length: number;
      get(index: number): {
        getString(index: number): string;
        loadCell(index: number, cell: ReplayCell): ReplayCell;
        setCellFromCodepoint(index: number, code: number, width: number, pen: ReplayCell): void;
      } | undefined;
    } } };
    buffer?: {
      savedY: number; ybase: number;
      lines?: { get(index: number): {
        length: number;
        resize(cols: number, fill: ReplayCell): void;
        setCell(index: number, cell: ReplayCell): void;
      } | undefined };
    };
  };
  _oscLinkService?: {
    registerLink(data: { uri: string; id?: string }): number;
    addLineToLink(id: number, row: number): void;
  };
}

function restoreFrameCells(terminal: Pick<Terminal,"resize">, core: ReplayCore, frame: TerminalReplayFrame) {
  const target = terminal as { options?: { allowProposedApi?: boolean }; buffer?: {
    active?: { type: string; getNullCell?(): ReplayCell };
  } };
  if (target.options?.allowProposedApi === false) return;
  const view = target.buffer?.active;
  if (!view?.getNullCell) return;
  const fill = view.getNullCell();
  if (!fill.setFromCharData) return;
  // A VT space used only to force wrapping would shift text when the
  // user later widens the pane. Preserve its style but remove its ink.
  const normal = core._bufferService?.buffers?.normal?.lines;
  if (normal) {
    for (const index of frame.normalBlanks ?? []) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= normal.length * frame.cols) continue;
      const line = normal.get(Math.floor(index / frame.cols));
      const x = index % frame.cols;
      if (line?.getString?.(x) === " " && line.loadCell && line.setCellFromCodepoint)
        line.setCellFromCodepoint(x, 0, 1, line.loadCell(x, fill));
    }
  }
  const lines = core._bufferService?.buffer?.lines;
  if (!lines || view.type !== "alternate") return;
  fill.setFromCharData([0, "", 1, 0]);
  const service = core._oscLinkService;
  for (const {row, length, cells} of frame.alternateTails ?? []) {
    if (!Number.isSafeInteger(row) || row < 0 || row >= frame.rows ||
        !Number.isSafeInteger(length) || length <= frame.cols || length > 500) continue;
    const line = lines.get(row);
    if (!line?.resize || !line.setCell || line.length !== frame.cols) continue;
    line.resize(length, fill);
    for (const [x, width, text, fg, bg, ext, link] of cells) {
      if (!Number.isSafeInteger(x) || x < frame.cols - 1 || x >= length ||
          (x === frame.cols - 1 && width !== 2) || ![0, 1, 2].includes(width)) continue;
      const cell = view.getNullCell();
      cell.setFromCharData([fg, text, width, 0]);
      cell.bg = bg;
      if (ext !== undefined) cell.extended.ext = ext;
      if (link && service?.registerLink && service.addLineToLink) {
        cell.extended.urlId = service.registerLink(link);
        service.addLineToLink(cell.extended.urlId, row);
      }
      line.setCell(x, cell);
    }
  }
}

export function writeReplayFrame(
  terminal: Pick<Terminal, "resize">,
  write: ReturnType<typeof createTerminalScrollback>["write"],
  frame: TerminalReplayFrame,
  tail: string,
  parsed: () => void,
) {
  terminal.resize(frame.cols, frame.rows);
  const end = frame.cursor + tail.length;
  const row = frame.savedCursorRow;
  const saved = row !== undefined && Number.isSafeInteger(row) && row >= frame.rows;
  const cells = frame.alternateTails?.length || frame.normalBlanks?.length;
  if (!saved && !cells) {
    write(frame.data + tail, end, parsed);
    return;
  }
  // xterm 6 exposes no VT command to save a position below the viewport.
  // Keep the in-bounds VT fallback for other versions. Queue both writes
  // now so live events cannot get ahead of the raw tail.
  write(frame.data, frame.cursor, () => {
    const core = (terminal as { _core?: ReplayCore })._core;
    const buffer = core?._bufferService?.buffer;
    if (core && cells) restoreFrameCells(terminal, core, frame);
    if (saved && buffer && typeof buffer.savedY === "number" && Number.isSafeInteger(buffer.ybase + row)) {
      buffer.savedY = buffer.ybase + row;
    }
    if (!tail) parsed();
  });
  if (tail) write(tail, end, parsed);
}
