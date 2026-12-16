import { expect, test } from "vitest";
import { Terminal } from "@xterm/xterm";
import { createTerminalScrollback, writeReplayFrame } from "../ui/terminal-scrollback";

test("clears between replayed chunks without inserting any terminal escape bytes", () => {
  const order: string[] = [];
  const callbacks: (() => void)[] = [];
  const scrollback = createTerminalScrollback({
    write(data, callback) {
      callbacks.push(() => {
        order.push(String(data));
        callback?.();
      });
    },
  }, () => order.push("clear"));

  scrollback.remember([112]);
  scrollback.write("\x1b[31", 112, () => order.push("parsed"));
  scrollback.write("mnew", 116, () => order.push("parsed"));
  expect(order).toEqual([]);
  for (const callback of callbacks.splice(0)) callback();
  expect(order.splice(0)).toEqual(["\x1b[31", "clear", "", "parsed", "mnew", "parsed"]);

  scrollback.replay();
  scrollback.write("old\x1b[31mnew", 116, () => order.push("parsed"));
  for (const callback of callbacks.splice(0)) callback();
  expect(order.splice(0)).toEqual(["old\x1b[31", "clear", "mnew", "parsed"]);

  scrollback.replay();
  scrollback.write("retained after clear", 145, () => order.push("parsed"));
  for (const callback of callbacks.splice(0)) callback();
  expect(order).toEqual(["", "clear", "retained after clear", "parsed"]);
});

test.each([true, false])("restores the saved row before more output, with attach tail %s", async (hasTail) => {
  const terminal = new Terminal({ cols: 20, rows: 4, allowProposedApi: true });
  try {
    const scrollback = createTerminalScrollback(terminal, () => terminal.clear());
    const frame = {
      data: "first\r\nsecond\r\nthird\x1b[3;1H\x1b7\x1b[H",
      rows: 3, cols: 10, cursor: 120, savedCursorRow: 3,
    };
    const suffix = "\x1b[3;1H\r\n\x1b8Z";
    const tail = hasTail ? suffix : "";
    let positionAtAck: number[] = [];
    writeReplayFrame(terminal, scrollback.write, frame, tail, () => {
      const b = terminal.buffer.active;
      positionAtAck = [b.cursorX, b.cursorY];
    });
    // Already-live events arrive before xterm has parsed any of the above.
    const live = (hasTail ? "" : suffix) + "!";
    await new Promise<void>((done) => scrollback.write(live, frame.cursor + suffix.length + 1, done));
    const b = terminal.buffer.active;
    expect(positionAtAck).toEqual(hasTail ? [1, 2] : [0, 0]);
    expect(b.getLine(b.baseY + 1)?.translateToString(true)).toBe("third");
    expect(b.getLine(b.baseY + 2)?.translateToString(true)).toBe("Z!");
  } finally {
    terminal.dispose();
  }
});

test("a renderer without saved registers still queues frame, raw tail and live output in order", () => {
  const calls: Array<string | number[]> = [];
  const callbacks: Array<() => void> = [];
  const write = (data: string, end: number, parsed: () => void) => {
    calls.push(data, [end]);
    callbacks.push(parsed);
  };
  writeReplayFrame(
    { resize: (cols, rows) => { calls.push([cols, rows]); } },
    write,
    { data: "vt", rows: 3, cols: 14, cursor: 408, savedCursorRow: 4 },
    "😀",
    () => calls.push("ack"),
  );
  write("!", 411, () => calls.push("live"));
  expect(calls.splice(0)).toEqual([[14, 3], "vt", [408], "😀", [410], "!", [411]]);
  for (const parsed of callbacks) parsed();
  expect(calls).toEqual(["ack", "live"]);
});
