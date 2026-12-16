import { expect, test } from "vitest";
import { prepareTerminalReflow } from "@yomni/plugin-sdk/terminal-reflow";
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

test.each([true, false])("reopening a narrow TUI preserves hidden columns across live input, with attach tail %s", async (hasTail) => {
  const terminal = new Terminal({ cols: 8, rows: 3, allowProposedApi: true });
  try {
    const sizes: number[] = [];
    terminal.onResize(({ cols }) => sizes.push(cols));
    const scrollback = createTerminalScrollback(terminal, () => terminal.clear());
    const frame = {
      data: "shell\x1b[?1049h\x1b[Habcdefg\r\nnext",
      rows: 3, cols: 8, cursor: 124,
      alternateTails: [
        { row: 0, length: 12, cells: [[7, 2, "好", 0, 0], [8, 0, "", 0, 0], [9, 1, "Z", 0x1000001, 0], [10, 1, "e\u0301", 0, 0]] },
        { row: 1, length: 12, cells: [] },
        { row: 2, length: 600, cells: [] },
      ],
    } as const;
    const suffix = "\r\x1b[4h01234\x1b[4l";
    let ack = 0;
    writeReplayFrame(terminal, scrollback.write, frame, hasTail ? suffix : "", () => { ack++; });
    await new Promise<void>((done) => scrollback.write((hasTail ? "" : suffix) + "!", frame.cursor + suffix.length + 1, done));
    const buffer = terminal.buffer.active;
    expect(ack).toBe(1);
    expect(sizes).toEqual([]);
    expect(buffer.getLine(2)?.length).toBe(8);
    terminal.resize(12, 3);
    expect(sizes).toEqual([12]);
    expect(buffer.getLine(0)?.translateToString(true)).toBe("abcdefg好Ze\u0301");
    expect(buffer.getLine(0)?.getCell(9)?.getFgColor()).toBe(1);
    expect(buffer.getLine(1)?.translateToString(true)).toBe("01234!ext");
    await new Promise<void>((done) => terminal.write("\x1b[?1049l!", done));
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("shell!");
  } finally {
    terminal.dispose();
  }
});

test.each([false, true])("only removes the soft-wrap placeholder when widening the shell, behind a TUI %s", async (alternate) => {
  const terminal = new Terminal({ cols: 5, rows: 4, allowProposedApi: true, reflowCursorLine: true });
  try {
    const scrollback = createTerminalScrollback(terminal, () => terminal.clear());
    const data = "abc  好" + (alternate ? "\x1b[?1049h\x1b[Habc !" : "");
    await new Promise<void>((done) => writeReplayFrame(terminal, scrollback.write, {
      data, cols: 5, rows: 4, cursor: 55, normalBlanks: [4, -1, 10001],
    }, "", done));
    const line = terminal.buffer.normal.getLine(0)!;
    expect(line.getCell(3)?.getChars()).toBe(" ");
    expect(line.getCell(4)?.getChars()).toBe("");
    if (alternate) expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("abc !");
    terminal.resize(10, 4);
    expect(terminal.buffer.normal.getLine(0)?.translateToString(true)).toBe("abc 好");
  } finally {
    terminal.dispose();
  }
});

test("an overwritten accent cannot replace a live accent on the far side of a wide wrap", async () => {
  const terminal = new Terminal({ cols: 6, rows: 4, allowProposedApi: true, reflowCursorLine: true });
  try {
    await new Promise<void>((done) => terminal.write("123456a中e\u0301a\u0301.\x1b[2;5Hb\r\n", done));
    const text = () => [0, 1].map(y => terminal.buffer.active.getLine(y)!.translateToString(true)).join("");
    expect(text()).toBe("123456a中e\u0301b.");
    prepareTerminalReflow(terminal, 8);
    terminal.resize(8, 4);
    expect(text()).toBe("123456a中e\u0301b.");
  } finally {
    terminal.dispose();
  }
});
