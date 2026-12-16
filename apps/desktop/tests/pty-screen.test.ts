import { Terminal } from "@xterm/headless";
import { afterEach, expect, it, vi } from "vitest";
import { PtyScreen } from "../src/main/processes/pty-screen";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function pair(cols = 10, rows = 5) {
  const reply = vi.fn();
  const pressure = vi.fn();
  const screen = new PtyScreen(cols, rows, reply, pressure);
  const expected = new Terminal({ cols, rows, allowProposedApi: true });
  const actual = new Terminal({ cols, rows, allowProposedApi: true });
  cleanup.push(() => {
    screen.dispose();
    actual.dispose();
    expected.dispose();
  });
  const write = (term: Terminal, data: string) =>
    new Promise<void>((resolve) => term.write(data, resolve));
  const read = (term: Terminal) => {
    const b = term.buffer.active;
    return {
      x: b.cursorX,
      y: b.cursorY,
      type: b.type,
      text: Array.from({ length: b.length }, (_, i) =>
        b.getLine(i)?.translateToString(true),
      ),
      wrapped: Array.from(
        { length: b.length },
        (_, i) => b.getLine(i)?.isWrapped,
      ),
      cells: Array.from({ length: b.length }, (_, y) =>
        Array.from({ length: term.cols }, (_, x) => {
          const c = b.getLine(y)!.getCell(x)!;
          return [
            c.getWidth(),
            c.getFgColor(),
            c.getBgColor(),
            +!!c.isBold(),
            +!!c.isDim(),
            +!!c.isInverse(),
            +!!c.isUnderline(),
          ].join("/");
        }),
      ),
      modes: term.modes,
    };
  };
  const restore = async (source: string, suffix = "") => {
    await write(expected, source);
    screen.write(source, false);
    const frame = await screen.snapshot(source.length);
    expect(frame).toMatchObject({ cols, rows, cursor: source.length });
    await write(actual, frame!.data);
    expect(read(actual)).toEqual(read(expected));
    if (suffix) {
      await write(expected, suffix);
      await write(actual, suffix);
      expect(read(actual)).toEqual(read(expected));
    }
    return frame!;
  };
  return { restore, reply, pressure, screen, actual, expected };
}

it.each([
  ["scrollback", "1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n7\x1b[2;3H", "X"],
  ["alternate screen", "prompt\x1b[?1049h0123456789\x1b[3;5H", "Z"],
  ["region", "header\r\nsecond\r\nthird\x1b[2;4r\x1b[4;2H", "\r\none\r\ntwo"],
  ["wrap", "0123456789", "Z"],
  ["wide cell at wrap", "12345678好", "下"],
  ["region with wrap", "header\x1b[2;5r\x1b[3;1H12345678好", "下"],
  ["alternate with margin", "\x1b[?1049h\x1b[2;4r\x1b[4;1H0123456789", "Y"],
  ["saved and wrap", "\x1b[2;3H\x1b7\x1b[1;1H0123456789", "x\x1b8Y"],
  ["dim to bold", "\x1b[2mno\x1b[22;1myes", "X"],
  ["dim and bold to bold", "\x1b[1;2mone\x1b[22;1mtwo", "3"],
  ["bold and dim to dim", "\x1b[1;2mabc\x1b[22;2mdef", "g"],
  ["edge pen", "\x1b[2;4r\x1b[2;1H\x1b[32;1m12345678好\x1b[0;94m", "下"],
  ["blank edge after erase", "\x1b[2;5r\x1b[2;1H1234567890\x1b[1K", "X"],
  ["combining mark at right edge", "\x1b[2;4r\x1b[2;1H012345678e", "\u0301!"],
  ["origin-relative region", "\x1b[2;4r\x1b[?6h\x1b[2;1H12345678好", "下"],
  ["scrolled saved cursor", "first\r\nkeep\x1b7\r\n3\r\n4\r\n5\r\n6", "\x1b8x"],
  [
    "return to a styled shell",
    "\x1b[31mnormal\x1b[?1049h\x1b[0mnew",
    "\x1b[?1049l!",
  ],
  [
    "wrapped normal screen after full screen",
    "abc 好12345\x1b[?1049h\x1b[3;1H1234567890",
    "\x1b[?1049l!",
  ],
  [
    "reverse video blank edge",
    "\x1b[2;4r\x1b[2;1H\x1b[7;31;44m123456789 \x1b[0m",
    "W",
  ],
  [
    "RGB pen and saved style",
    "\x1b[38;2;1;2;3m\x1b[3;1H\x1b7\x1b[0mline",
    "\x1b8X",
  ],
  ["insert mode", "\x1b[4hhello\x1b[1;2H", "Z"],
  [
    "mixed intensity with wrapping",
    "\x1b[2mone\x1b[1;22;1mtwo-three-four",
    "X",
  ],
  ["multiple wrapped lines", "0123456789中文字ab12xyz45678901", "!"],
  ["erase and reset", "\x1b[?25l\x1b[2;5r\x1b[?1006h\x1b7x\x1bchello", "Y"],
  [
    "intensity in scrollback",
    "\x1b[2ma\x1b[22;1mB\x1b[0m\r\n1\r\n2\r\n3\r\n4\r\n5",
    "!",
  ],
  [
    "repeated intensity across rows",
    "\x1b[1;2m+1\x1b[22;2m+2\x1b[22;1m+3\x1b[0m\r\n".repeat(7),
    "!",
  ],
  [
    "shell intensity under an alternate buffer",
    "\x1b[2ma\x1b[22;1mB\x1b[?1049h\x1b[Hnew",
    "\x1b[?1049lY",
  ],
  ["painted trailing rows", "\x1b[44m\x1b[2J\x1b[Hhead\x1b[0m\r\nrow", "!\r\n"],
  [
    "alternate painted rows",
    "PS\x1b[?1049h\x1b[44m\x1b[2J\x1b[2;3Hview",
    "\x1b[?1049lY",
  ],
  [
    "wrapped top of scrolled alternate screen",
    "\x1b[?1049h" + "A".repeat(55),
    "B",
  ],
  [
    "inverse blank left of overwritten wide glyph",
    "\u597d\x1b[7;32;44m\x1b[1;2HX",
    "Y",
  ],
  [
    "overwrite after a wide glyph with wrap disabled",
    "\x1b[?7l12345678\u597dX\r\nnext",
    "Y",
  ],
  [
    "link crossing a wide wrap",
    "123456789\x1b]8;;https://example.test\x07\u597d\u4e16\x1b]8;;\x07",
    ".",
  ],
  ["no-wrap overprint at live cursor", "\x1b[?7l12345678\u597dX", "Y"],
  [
    "hidden underline after cursor restore",
    "\x1b[4m\x1b8",
    "\x1b]8;;https://example.test\x07L\x1b]8;;\x07!",
  ],
  ["saved cursor", "\x1b[2;2H\x1b7abc\x1b[5;4H", "\x1b8R"],
  [
    "DEC private saved cursor",
    "\x1b[2;2H\x1b[?1048habc\x1b[5;4H",
    "\x1b[?1048lR",
  ],
  ["newline mode", "first\x1b[20h", "\nB"],
  ["custom tab stops", "\x1b[3g\x1b[4G\x1bH\r", "A\tB"],
  ["cleared tab stops", "\x1b[3g", "A\tB"],
  ["DEC line drawing", "\x1b(0lqqk", "mqqj\x1b(Bok"],
  ["line drawing in G1", "\x1b)0\x0elqqk", "mqqj\x0fqq"],
  ["line drawing after shift out", "\x1b)0ascii", "\x0elqqk\x0f"],
  ["saved line drawing", "\x1b(0lq\x1b7\x1b(Babc", "\x1b8qk"],
  ["line drawing soft reset", "\x1b(0lqqk\x1b[!p", "qq"],
  [
    "normal tab stops under full screen",
    "\x1b[3g\x1b[4G\x1bH\r\x1b[?1049h",
    "\x1b[?1049lA\tB",
  ],
  ["modes", "\x1b[?1h\x1b[?2004h\x1b[?1002h\x1b[?1006h\x1b[?25l", "x"],
])(
  "restores %s and continues in the correct cells",
  async (_label, source, suffix) => {
    await pair().restore(source, suffix);
  },
);

it.each([
  ["overlong row", "abcdefghijkl", "abcdefgh"],
  ["clipped wide glyph", "abcdefg\u597d", "abcdefg"],
])(
  "clips the alternate screen after shrink without moving the next row: %s",
  async (_name, text, clipped) => {
    const { screen, actual } = pair(12, 4);
    screen.write("PS\x1b[?1049h\x1b[H" + text + "\r\nnext", false);
    screen.resize(8, 3);
    const frame = await screen.snapshot(100);
    actual.resize(8, 3);
    await new Promise<void>((done) => actual.write(frame!.data, done));
    const b = actual.buffer.active;
    expect(b.getLine(0)?.translateToString(true)).toBe(clipped);
    expect(b.getLine(1)?.translateToString(true)).toBe("next");
    expect(b.getLine(1)?.isWrapped).toBe(false);
    expect([b.cursorX, b.cursorY]).toEqual([4, 1]);
    await new Promise<void>((done) => actual.write("\x1b[?1049l!", done));
    expect(actual.buffer.active.getLine(0)?.translateToString(true)).toBe(
      "PS!",
    );
  },
);

it("keeps a no-wrap overwrite in place when widening the next prompt", async () => {
  const { screen, actual } = pair(10, 5);
  screen.write("\x1b[?7l12345678\u597dX\r\nnext", false);
  screen.resize(16, 6);
  const frame = await screen.snapshot(30);
  actual.resize(16, 6);
  await new Promise<void>((done) => actual.write(frame!.data, done));
  const line = actual.buffer.normal.getLine(0)!;
  expect(line.getCell(8)?.getChars()).toBe("\u597d");
  expect(line.getCell(9)?.getChars()).toBe("X");
  expect(line.getCell(10)?.getChars()).toBe("");
  expect(actual.buffer.normal.getLine(1)?.translateToString(true)).toBe("next");
});

it.each([6, 10])(
  "keeps the last blank row when a trailing wide character is clipped to %i columns",
  async (cols) => {
    const { screen, actual } = pair(cols + 4, 4);
    screen.write("shell\x1b[?1049h\x1b[3;" + cols + "H\u4f60\x1b[3;1H", false);
    screen.resize(cols, 3);
    const frame = await screen.snapshot(80);
    actual.resize(cols, 3);
    const write = (text: string) =>
      new Promise<void>((done) => actual.write(text, done));
    await write(frame!.data);
    const b = actual.buffer.active;
    expect([b.length, b.cursorY, b.cursorX]).toEqual([3, 2, 0]);
    const edge = b.getLine(2)!.getCell(cols - 1)!;
    expect([edge.getChars(), edge.getWidth()]).toEqual(["", 1]);
    await write("next");
    expect(b.getLine(2)?.translateToString(true)).toBe("next");
    await write("\x1b[?1049l!");
    expect(actual.buffer.active.getLine(0)?.translateToString(true)).toBe(
      "shell!",
    );
  },
);

it("drops oversized history before dropping the visible screen, without splitting an escape", async () => {
  const cell =
    "\x1b]8;id=test;https://example.test/" +
    "x".repeat(6400) +
    "\x07L\x1b]8;;\x07.";
  const { screen, actual } = pair(24, 4);
  const large =
    "early\r\n" +
    (cell.repeat(10) + "\r\n").repeat(18) +
    "1\r\n2\r\n3\r\nlatest";
  screen.write(large, false);
  const frame = await screen.snapshot(large.length);
  expect(frame?.cursor).toBe(large.length);
  expect(frame?.data).not.toContain("early");
  expect(frame?.data).not.toContain("example.test");
  await new Promise<void>((done) => actual.write(frame!.data + "!", done));
  expect(actual.buffer.active.getLine(3)?.translateToString(true)).toBe(
    "latest!",
  );
  const { screen: veryWide } = pair(160, 4);
  veryWide.write(cell.repeat(180), false);
  await expect(veryWide.snapshot(420)).resolves.toBeUndefined();
});

it("restores scrollback links even under an alternate screen", async () => {
  const { actual, restore } = pair();
  const link = "\x1b]8;id=history;https://example.test/page\x07";
  await restore(
    link + "a\x1b]8;;\x07b\r\n1\r\n2\r\n3\r\n4\r\n5\x1b[?1049h\x1b[Hpage",
    "\x1b[?1049l",
  );
  const first = actual.buffer.normal.getLine(0)!;
  expect(
    (first.getCell(0) as unknown as { extended?: { urlId?: number } }).extended
      ?.urlId,
  ).toBeGreaterThan(0);
  expect(first.getCell(1)?.isUnderline()).toBe(0);
});

it("restores completed and open OSC 8 links without extending them to unrelated cells", async () => {
  const { actual, restore } = pair();
  const link = "\x1b]8;id=tag;https://example.test/path\x07";
  const frame = await restore(link + "a\x1b]8;;\x07b" + link, "c");
  expect(frame.data).toContain("https://example.test/path");
  const line = actual.buffer.active.getLine(0)!;
  const linkId = (i: number) =>
    (line.getCell(i) as unknown as { extended?: { urlId?: number } }).extended
      ?.urlId ?? 0;
  expect(linkId(0)).toBeGreaterThan(0);
  expect(linkId(1)).toBe(0);
  expect(linkId(2)).toBe(linkId(0));
});

it.runIf(process.platform === "win32")(
  "keeps an idle ConPTY prompt intact when it wraps without a repaint",
  async () => {
    const { screen, actual } = pair(40, 5);
    const prompt = "PS C:\\workspace\\交付\\project> ";
    screen.write("ready\r\n" + prompt, false);
    for (const width of [15, 40]) {
      screen.resize(width, 5);
      const frame = await screen.snapshot(45);
      actual.reset();
      actual.resize(width, 5);
      await new Promise<void>((done) => actual.write(frame!.data, done));
      const b = actual.buffer.active;
      const text = Array.from({ length: b.length }, (_, i) =>
        b.getLine(i)?.translateToString(true),
      ).join("");
      expect(text.trimEnd()).toBe("ready" + prompt.trimEnd());
    }
  },
);

it.runIf(process.platform === "win32")(
  "keeps scrolled ConPTY rows in history when a pane gets taller",
  async () => {
    const { screen, actual } = pair(12, 3);
    screen.write("history\r\none\r\ntwo\r\nthree", false);
    screen.resize(12, 5);
    const frame = await screen.snapshot(30);
    actual.resize(12, 5);
    await new Promise<void>((done) => actual.write(frame!.data, done));
    const b = actual.buffer.active;
    expect(b.getLine(b.baseY)?.translateToString(true)).toBe("one");
    expect(b.cursorY).toBe(2);
  },
);

it("keeps the final geometry and forwards only queries issued offline", async () => {
  const { screen, reply } = pair();
  screen.write("\x1b[6n\x1b]7;file:///D:/example\x07\x1b]52;c;Zm9v\x07", false);
  screen.resize(34, 12);
  screen.write("\x1b[8;22H\x1b[6n", true);
  screen.write("\x1b[6n", false);
  const frame = await screen.snapshot(100);
  expect(frame).toMatchObject({ cols: 34, rows: 12 });
  expect(frame!.data).toContain("file:///D:/example");
  expect(frame!.data).not.toMatch(/Zm9v|6n/);
  expect(reply).toHaveBeenCalledExactlyOnceWith("\x1b[8;22R");
});

it("settles queued frame requests immediately when the retained screen is released", async () => {
  const { screen, pressure, reply } = pair();
  screen.write("abcde".repeat(110000) + "\x1b[6n", true);
  const first = screen.snapshot(42);
  const second = screen.snapshot(43);
  screen.dispose();
  expect(pressure.mock.calls).toEqual([[true], [false]]);
  expect(reply).not.toHaveBeenCalled();
  await expect(Promise.all([first, second])).resolves.toEqual([
    undefined,
    undefined,
  ]);
}, 1000);

it.runIf(process.platform === "win32").each([0, 3, 20])(
  "preserves the Windows prompt line for absolute repaints after a clear with %i prior lines",
  async (prior) => {
    const { screen, actual } = pair(16, 6);
    const prompt = "PS C:\\workspace\\project> ";
    const column = (prompt.length % 16) + 1;
    const row = Math.min(6, prior + 2);
    screen.write("old\r\n".repeat(prior) + prompt, false);
    screen.clear();
    screen.write("\x1b[" + row + ";" + column + "Hdir", true);
    const frame = await screen.snapshot(72);
    expect(frame!.data).not.toContain("old");
    await new Promise<void>(done => actual.write(frame!.data, done));
    const b = actual.buffer.active;
    expect(b.baseY).toBe(0);
    expect(b.cursorY).toBe(row - 1);
    expect(b.getLine(row - 2)?.translateToString(true)).toBe(prompt.slice(0, 16));
    expect(b.getLine(row - 1)?.translateToString(true)).toBe(prompt.slice(16) + "dir");
  },
);

it("bounds input backlog and never restores cleared scrollback", async () => {
  const { screen, pressure } = pair(100, 24);
  screen.write("old\r\n".repeat(110000), false);
  screen.clear();
  screen.write("fresh", true);
  const snapshot = await screen.snapshot(550005);
  expect(pressure.mock.calls).toEqual([[true], [false]]);
  expect(snapshot!.data).not.toContain("old");
  expect(snapshot!.data).toContain("fresh");
});

it.each([
  ["pixel coordinates", "\x1b[?1002;1016h"],
  ["pending pixel coordinates", "\x1b[?1016h"],
  ["cell then pixel", "\x1b[?1006;1016h"],
  ["pixel then cell", "\x1b[?1016;1006h"],
  ["disable pixels while using cells", "\x1b[?1006h\x1b[?1016l"],
  ["disable cells while using pixels", "\x1b[?1016h\x1b[?1006l"],
  ["alternate buffer", "\x1b[?1049h\x1b[?1016h\x1b[?1003h\x1b[?25l"],
  ["reset after pixels", "\x1b[?1016h\x1bc"],
  ["soft reset after hidden cursor", "\x1b[?1016h\x1b[?25l\x1b[!p"],
])("answers terminal mode queries after restoring %s", async (_name, input) => {
  const { expected, actual, restore } = pair();
  await restore(input);
  const modes = async (term: Terminal) => {
    const answers: string[] = [];
    const listener = term.onData((value) => answers.push(value));
    const queries = [1006, 1016, 1002, 1003, 25]
      .map((mode) => "\x1b[?" + mode + "$p")
      .join("");
    await new Promise<void>((done) => term.write(queries, done));
    listener.dispose();
    expect(answers.length).toBe(5);
    return answers;
  };
  expect(await modes(actual)).toEqual(await modes(expected));
});

it("keeps the saved row below a shortened viewport until a new save", async () => {
  const { screen } = pair(10, 4);
  screen.write("one\r\ntwo\r\nthree\r\n\x1b7\x1b[1;1H", false);
  screen.resize(10, 3);
  expect(await screen.snapshot(26)).toMatchObject({
    rows: 3,
    savedCursorRow: 3,
  });
  screen.write("\x1b[2;1H\x1b7", false);
  expect(await screen.snapshot(34)).not.toHaveProperty("savedCursorRow");
});

it("retains clipped wide glyphs and off-screen styles only on a narrowed alternate buffer", async () => {
  const { screen } = pair(12, 4);
  const data =
    "shell\x1b[?1049h\x1b[Habcdefg\x1b[31m好Z\x1b]8;id=doc;https://example.test/page\x07e\u0301\x1b]8;;\x07";
  screen.write(data, false);
  await expect(screen.snapshot(data.length)).resolves.not.toHaveProperty(
    "alternateTails",
  );
  screen.resize(8, 4);
  const frame = await screen.snapshot(data.length);
  expect(frame!.data).not.toContain("https://example.test/page");
  const rows = JSON.parse(JSON.stringify(frame)).alternateTails;
  expect(rows[0]).toMatchObject({ row: 0, length: 12 });
  expect(rows[0].cells.map((c: unknown[]) => c.slice(0, 3))).toEqual([
    [7, 2, "好"],
    [8, 0, ""],
    [9, 1, "Z"],
    [10, 1, "e\u0301"],
  ]);
  expect(rows[0].cells[0][3]).not.toBe(0);
  expect(rows[0].cells[3][6]).toEqual({
    uri: "https://example.test/page",
    id: "doc",
  });
  expect(rows[1]).toEqual({ row: 1, length: 12, cells: [] });
  screen.write("\x1b[?1049l", false);
  await expect(screen.snapshot(300)).resolves.not.toHaveProperty(
    "alternateTails",
  );
});

it("keeps the visible frame if links in hidden columns exceed the frame budget", async () => {
  const { screen } = pair(220, 4);
  const data =
    "\x1b[?1049h\x1b[Hvisible!\x1b]8;;https://example.test/" +
    "x".repeat(6400) +
    "\x07" +
    "L".repeat(200) +
    "\x1b]8;;\x07";
  screen.write(data, false);
  screen.resize(8, 4);
  const frame = await screen.snapshot(data.length);
  expect(frame!.data).toContain("visible!");
  expect(frame!.alternateTails).toBeUndefined();
});

it("preserves live combining characters on a wide wrap without copying overwritten text", async () => {
  const { screen, actual } = pair(6, 4);
  const input = "123456a中e\u0301a\u0301.\x1b[2;5Hb\r\n";
  screen.write(input, false);
  screen.resize(8, 4);
  const frame = await screen.snapshot(input.length);
  expect(JSON.stringify(frame)).not.toContain("a\u0301");
  actual.resize(8, 4);
  await new Promise<void>((done) => actual.write(frame!.data, done));
  expect(actual.buffer.active.getLine(0)?.translateToString(true)).toBe(
    "123456a",
  );
  expect(actual.buffer.active.getLine(1)?.translateToString(true)).toBe(
    "中e\u0301b.",
  );
});

it("marks an empty soft-wrap boundary but not an actual space from the shell", async () => {
  const { screen } = pair(5, 4);
  screen.write("abc 好", false);
  const snapshot = await screen.snapshot(6);
  expect(snapshot?.normalBlanks).toEqual([4]);
  screen.write("\x1b[1;5H ", false);
  expect(await screen.snapshot(15)).not.toHaveProperty("normalBlanks");
});
