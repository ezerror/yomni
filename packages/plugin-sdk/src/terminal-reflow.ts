// xterm 6 keeps old strings in _combined after an ordinary glyph
// overwrites a combining character. When a double-width cell moves past a
// wrap, BufferLine.copyCellsFrom can copy those stale strings onto live
// combining characters. Never copy erased output into a reconnect frame.
type Line = {
  isWrapped: boolean;
  isCombined?(index: number): number;
  _combined?: Record<number, string>;
};

function discardOverwritten(line: Line) {
  const combined = line._combined;
  if (!combined || !line.isCombined) return;
  for (const key in combined) {
    const index = Number(key);
    if (Number.isInteger(index) && !line.isCombined(index))
      delete combined[index];
  }
}

/** Prepare wrapped rows before an xterm column change in either renderer. */
export function prepareTerminalReflow(
  terminal: { readonly cols: number },
  cols: number,
): void {
  if (terminal.cols === cols) return;
  const core = (
    terminal as {
      _core?: {
        _bufferService?: {
          buffers?: {
            normal?: {
              lines?: { length: number; get(index: number): Line | undefined };
            };
          };
        };
      };
    }
  )._core;
  const lines = core?._bufferService?.buffers?.normal?.lines;
  if (!lines?.get) return;
  // Only soft-wrapped normal lines take part in xterm's reflow. The
  // alternate buffer is deliberately left alone.
  let previous: Line | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines.get(i);
    if (line?.isWrapped) {
      if (previous && !previous.isWrapped) discardOverwritten(previous);
      discardOverwritten(line);
    }
    previous = line;
  }
}

type ClearBuffer = {
  y: number;
  ybase: number;
  savedY: number;
  lines: {
    get(index: number): Line | undefined;
    set(index: number, line: Line): void;
  };
};

/** ConPTY can repaint an edit at an absolute screen position even after
 * ClearPseudoConsole. Keep the logical input line on its physical rows.
 * This runs at a precise point in the write queue, so it must not inject VT
 * bytes or finish a partial escape sequence. */
export function clearTerminalScrollback(
  terminal: { readonly rows: number; clear(): void },
  conpty: boolean,
): void {
  const service = (terminal as {
    _core?: { _bufferService?: { buffer?: ClearBuffer; buffers?: { normal?: ClearBuffer } } };
  })._core?._bufferService;
  const buffer = service?.buffers?.normal;
  if (!conpty || !buffer || buffer !== service?.buffer || !buffer.lines?.get || !buffer.lines.set)
    return terminal.clear();

  const { lines, y, ybase, savedY } = buffer;
  let start = y;
  while (start > 0 && lines.get(ybase + start)?.isWrapped) start--;
  const input: Line[] = [];
  for (let row = start; row < terminal.rows; row++) {
    const line = lines.get(ybase + row);
    if (!line || (row > y && !line.isWrapped)) break;
    input.push(line);
  }
  terminal.clear();
  // xterm 6 clears markers and history, moves the row at the cursor to
  // row zero and fills the remaining viewport with distinct blank rows.
  if (!input.length || buffer.ybase !== 0 || buffer.y !== 0) return;
  if (start > 0) {
    const blank = lines.get(y);
    if (!blank) return;
    lines.set(0, blank);
  }
  input[0]!.isWrapped = false;
  input.forEach((line, index) => lines.set(start + index, line));
  buffer.y = y;
  buffer.savedY = Math.max(0, savedY - ybase);
}
