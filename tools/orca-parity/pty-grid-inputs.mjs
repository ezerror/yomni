// Local synthetic output only. Every case also writes after reattachment.
export function fixedScreens() {
  const cases = [];
  for (const [cols, rows] of [
    [12, 4],
    [20, 6],
    [40, 8],
  ]) {
    const full = "x".repeat(cols),
      back = "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\neight\r\nnine\r\n";
    for (const [label, resize] of Object.entries({
      same: null,
      narrow: [cols - 4, rows - 1],
      wide: [cols + 7, rows + 2],
    })) {
      function add(name, before, suffix = "X", after = "") {
        cases.push({
          id: name + "/" + cols + "x" + rows + "/" + label,
          before,
          suffix,
          after,
          resize,
          cols,
          rows,
        });
      }
      add("edit", "user$ abcdefg\x1b[3D", "YU\x1b[K\r\nOK");
      add("dense", full.repeat(rows + 3), "9");
      add("saved-bottom", "a\x1b[" + rows + ";1H\x1b7\x1b[H", "\x1b[999;1H\r\n\x1b8Z");
      add("rgb", "\x1b[38;2;25;102;255;48;5;121mColor\x1b[39m next", "\r\n\x1b[49mplain");
      add("prompt", "PS D:\\\u5de5\u4f5c\\\u8def\u5f84\\test> \u4e2d\u6587 abc", "\u65b0\ud83d\ude00");
      add("wide", full.slice(1) + "\u4e2d\u6587\u5bbd\u5ea6", "e\u0301");
      add("unicode", "\u4e2d\u6587\ud83d\udce6 " + "e\u0301".repeat(cols) + "\r\n\u4f60\u597d", "a\u0301");
      add("progress", back + "\r\x1b[92m95%\x1b[K\r\x1b[33m99%\x1b[K", "\r\x1b[32m100%\x1b[K\r\n");
      add("back-pen", "\x1b[2mone\x1b[22;1mBOLD\x1b[0m\r\n" + back, "C");
      add("ramp", "\x1b[1;2m+1\x1b[22;2m+2\x1b[22;1m+3\x1b[0m\r\n".repeat(rows + 1));
      add("save-relative", back + "$ abc\x1b7\r\nnext", "\x1b8OK");
      add("margin", back + "\x1b[2;4r\x1b[?6h\x1b[2;3H" + "XY", "\r\nA\r\nB\r\nC");
      add(
        "margin-resized",
        back + "\x1b[2;4r\x1b[?6h\x1b[2;3H" + "XY",
        "\r\nA\r\nB\r\nC",
        "\x1b[2;3r\x1b[?6h\x1b[2;1H>",
      );
      add("saved-pen", "\x1b[32mabc\x1b7\x1b[0m\r\nY", "\x1b8green");
      add("modes", "X\x1b[?1;25;1004;1006;2004h\x1b[4h\x1b[?7l", "XYZ");
      add("tabs", "a\x1b[3g\x1b[5G\x1bH\r", "A\tB");
      add("charset", "\x1b(0lqqqk", "mqqqj\x1b(B!");
      add("osc-links", "\x1b]8;;https://example.com\x07abc\x1b]8;;\x07def", "\u597d");
      add("under", "\x1b[4;91mabc\x1b[24;53mcde\x1b[0m", "Next");
      add("clear", back + "\x1b[2J\x1b[H$ a", "w");
      add("wrap-alt", full + "\x1b[?1049h\x1b[Hpage", "\x1b[?1049l1");
      add("alt-normal", back + "\x1b[31mabc\x1b[?1049h\x1b[0m\x1b[H" + full + "\r\n2", "\x1b[?1049l!");
      add("alt-edge", back + "$ PS\x1b[?1049h\x1b[H\x1b[2;3r" + full, "X\x1b[?1049lZ");
      add("alt-save", "\x1b[?1049h\x1b[2;3H\x1b7\x1b[Hline", "\x1b8X");
      add("alt-pen", "\x1b[2ma\x1b[22;1mb\x1b[?1049h\x1b[Hnew", "\x1b[?1049l!");
      add("alt47", "echo\x1b[?47h\x1b[2;5HXYZ", "\x1b[?47lX");
      add("alt1047", back + "shell\x1b[?1047h\x1b[2;3Hk", "\x1b[?1047l!");
      add("alt-color", back + "$ \x1b[32mrun\x1b[?1049h\x1b[H\x1b[44m\x1b[2J\x1b[2;3Hview", "\x1b[?1049lZ");
      add("insert", full + "\r\x1b[4h\x1b[3G", "insert");
      add("styled-blank", "\x1b[44m\x1b[2J\x1b[Hheader\x1b[0m\r\nrow", "!\r\n");
      add("nl-mode", "start\x1b[20h", "X\nY");
    }
  }

  return cases;
}

// A seeded stream makes a reported failure reproducible by itself.
export function mixedScreen(seed) {
  let n = seed;
  const rand = () => (n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296;
  const int = (max) => Math.floor(rand() * max);
  const pick = (arr) => arr[int(arr.length)];
  const cols = pick([10, 14, 18, 24, 30, 45]),
    rows = pick([4, 6, 8]);
  const pattern = pick([
    "prompt",
    "prompt",
    "prompt",
    "dialog",
    "dialog",
    "log",
    "log",
    "full",
    "full",
    "graphics",
    "editor",
  ]);
  const prefixes = ["$ ", "PS C:\\projects\\folder\\example> ", "\x1b[32m\u9879\u76ee\x1b[0m$ "];
  const marks = [
    "\u6587\u4ef6",
    "ok",
    " \u4f60\u597d ",
    " >",
    "A",
    "\u6d4b\u8bd5",
    "12345",
    "-\u03b1",
    "a\u0301",
    "\ud83d\ude0a",
    "e\u0301",
    "\u2605",
    "\x1b[92mOK\x1b[0m",
    "\x1b[31mERR\x1b[0m",
    "prompt$ ",
  ];
  const draw = [
    "\x1b[0;34m",
    "\x1b[1;2m",
    "\x1b[22;1m",
    "\x1b[22;2m",
    "\x1b[7m",
    "\x1b[0m",
    "\x1b[38;5;125m",
    "\x1b[0;48;2;14;52;96m",
    "\x1b[0;1;7;44m",
    "\x1b[2;3m",
    "\x1b[0m",
    "\x1b[41m",
    "\x1b[4m",
    "\x1b[0;91m",
  ];
  const move = [
    "\x1b[1;1H",
    "\r\n",
    "\r\n",
    "\r",
    "\x1b[1D",
    "\x1b[4C",
    "\x1b[2B",
    "\x1b[A",
    "\r\x1b[K",
    "\x1b[K",
    "\x1b[2K",
    "\x1b[2J\x1b[H",
    "\x1b[2X",
    "\x1b[4X",
  ];
  function seq(count) {
    let text = "";
    for (let k = 0; k < count; k++) {
      const a = int(100);
      if (a < 36) text += pick(marks);
      else if (a < 50) text += pick(draw);
      else if (a < 69) text += pick(move);
      else if (a < 74) text += "\x1b[" + (1 + int(rows)) + ";" + (1 + int(cols)) + "H";
      else if (a < 82) text += "\r\n";
      else if (a < 86) text += "X".repeat(1 + int(cols + 3));
      else if (a < 89) text += "\x1b]8;id=t;https://example.test/page\x07" + pick(marks) + "\x1b]8;;\x07";
      else if (a < 93) text += pick(["\x1b7", "\x1b8", "\x1b[?1048h", "\x1b[?1048l"]);
      else if (a < 96)
        text += pick([
          "\x1b[?2004h",
          "\x1b[?1006;1003h",
          "\x1b[?25l",
          "\x1b[?7h",
          "\x1b[?7l",
          "\x1b[?1;66h",
          "\x1b[?1002;1016h",
        ]);
      else text += pick(["\x1b[2;4r", "\x1b[r", "\x1b[?6h", "\x1b[?6l", "\x1b[4h", "\x1b[4l"]);
    }
    return text;
  }
  const separator = pick(["\r\n", "\r\n", "\r\n", "\r\x1b[K"]);
  const intro = pick(prefixes) + pick(marks) + "\r\n";
  let before = intro,
    after = "",
    suffix = "X\r\nnext";
  const log = () =>
    Array.from(
      { length: rows + 2 + int(8) },
      () => pick(draw) + pick(marks) + " " + pick(marks) + "\x1b[0m" + separator,
    ).join("");
  if (pattern === "prompt") {
    before += log() + pick(prefixes) + pick(marks);
    suffix = pick(["\u8bd5\u8bd5", "\x1b[1Dx", "a\u0301", "\x08\x1b[K" + pick(marks), "!"]);
  }
  if (pattern === "log") {
    before += log() + seq(12);
    after = seq(4);
    suffix = seq(7);
  }
  if (pattern === "dialog" || pattern === "editor") {
    before += log() + "\x1b[?1049h\x1b[H\x1b[0m" + pick(draw) + "\x1b[2J" + seq(26);
    after = seq(6);
    suffix = pattern === "dialog" ? "\x1b[?1049lprompt$ " : seq(5);
  }
  if (pattern === "full") {
    before += seq(45);
    after = seq(8);
    suffix = seq(8);
  }
  if (pattern === "graphics") {
    before += log() + pick(["\x1b(0", "\x1b)0\x0e"]) + "lqqqk";
    suffix = "mqj\x0f\x1b(B.";
  }
  const resize = pick([null, null, [cols - 4, rows - 1], [cols + 6, rows + 3], [cols - 3, rows + 1], [cols, rows - 1]]);
  return {
    id: pattern + "/" + seed + "/" + (resize ? "resized" : "same"),
    cols,
    rows,
    before,
    after,
    suffix,
    resize,
  };
}
