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
