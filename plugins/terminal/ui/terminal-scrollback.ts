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
  if (row === undefined || !Number.isSafeInteger(row) || row < frame.rows) {
    write(frame.data + tail, end, parsed);
    return;
  }
  // xterm 6 exposes no VT command to save a position below the viewport.
  // Keep the in-bounds VT fallback for other versions. Queue both writes
  // now so live events cannot get ahead of the raw tail.
  write(frame.data, frame.cursor, () => {
    type Registers = { savedY: number; ybase: number };
    const core = (terminal as { _core?: { _bufferService?: { buffer?: Registers } } })._core;
    const buffer = core?._bufferService?.buffer;
    if (buffer && typeof buffer.savedY === "number" && Number.isSafeInteger(buffer.ybase + row)) {
      buffer.savedY = buffer.ybase + row;
    }
    if (!tail) parsed();
  });
  if (tail) write(tail, end, parsed);
}
