import type { Terminal } from "@xterm/xterm";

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
