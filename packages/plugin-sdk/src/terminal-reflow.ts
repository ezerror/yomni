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
