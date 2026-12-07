import type { ILinkProvider, Terminal } from "@xterm/xterm";
import { expect, it } from "vitest";
import { terminalHttpLinks } from "../ui/terminal-links";

type Glyph = { chars: string; width: number };
const cols = 40;
const base = "https://example.com/";
const wide = "界";

function openAt(
  rows: string[],
  x: number,
  y: number,
  columns = cols,
  softWrap = false,
) {
  const providers: ILinkProvider[] = [];
  let opened: string | undefined;
  let cell: Glyph | undefined;
  const buffer = rows.map((text, index) => {
    const cells = Array.from(text.replaceAll("👩‍💻", "\ue000"), (char) => {
      const chars = char === "\ue000" ? "👩‍💻" : char;
      return { chars, width: chars === wide || char === "\ue000" ? 2 : 1 };
    }).flatMap((glyph) =>
      glyph.width === 2 ? [glyph, { chars: "", width: 0 }] : [glyph],
    );
    return {
      isWrapped: softWrap && index > 0,
      length: columns,
      translateToString: () => text.trimEnd(),
      getCell: (column: number) => {
        cell = cells[column] ?? { chars: "", width: 1 };
      },
    };
  });
  const addon = terminalHttpLinks((_event, url) => {
    opened = url;
  });
  addon.activate({
    buffer: {
      active: {
        getLine: (row: number) => buffer[row],
        getNullCell: () => ({
          getChars: () => cell!.chars,
          getWidth: () => cell!.width,
        }),
      },
    },
    registerLinkProvider(value: ILinkProvider) {
      providers.push(value);
      return { dispose() {} };
    },
  } as unknown as Terminal);
  for (const provider of providers) {
    provider.provideLinks(y, (links) => {
      const link = links?.find(
        ({ range }) =>
          range.start.y <= y &&
          range.end.y >= y &&
          (range.start.y !== y || range.start.x <= x) &&
          (range.end.y !== y || range.end.x >= x),
      );
      link?.activate({} as MouseEvent, link.text);
    });
    if (opened) break;
  }
  addon.dispose();
  return opened;
}

function rowsOf(text: string, width = cols) {
  return Array.from({ length: Math.ceil(text.length / width) }, (_, i) =>
    text.slice(i * width, (i + 1) * width),
  );
}

const first = base.padEnd(cols, "a");

it("keeps links recognized by xterm across soft-wrapped rows", () => {
  const tail = "continue";
  expect(openAt([first, tail], 4, 2, cols, true)).toBe(first + tail);
});

it("opens both rows of a URL hard-wrapped inside TUI padding", () => {
  const url = `${base}example-project/pull/1234567890`;
  const rows = rowsOf(url, cols - 4).map((row) => `  ${row}  `);
  expect([openAt(rows, 4, 1), openAt(rows, 4, 2)]).toEqual([url, url]);
});

it.each([wide, "👩‍💻"])(
  "opens a hard-wrapped URL starting its next row with %s",
  (glyph) => {
    const head = `${base}wide/`.padEnd(cols - 1, "c");
    const tail = `${glyph}tail`;
    const url = new URL(head + tail).href;
    expect([
      openAt([head, tail], 11, 1),
      openAt([head, tail], glyph === wide ? 3 : 1, 2),
    ]).toEqual([url, url]);
  },
);

it("does not use the wide-glyph tolerance for an ASCII continuation row", () => {
  const head = base.padEnd(cols - 1, "a");
  expect([openAt([head, "next"], 11, 1), openAt([head, "next"], 2, 2)]).toEqual(
    [head, undefined],
  );
});

it.each(["Description: 123", "Description:", "HTTP/2:200"])(
  "does not append the next-row label %s to a complete URL",
  (label) => {
    const head = `${base.padEnd(cols - 1, "a")}/`;
    expect([openAt([head, label], 11, 1), openAt([head, label], 2, 2)]).toEqual(
      [head, undefined],
    );
  },
);

it("does not append the next row when it begins with another URL", () => {
  const other = "https://two.test/path";
  expect([
    openAt([first, other], 11, 1),
    openAt([first, other], 11, 2),
  ]).toEqual([first, other]);
});

it("keeps a full-width continuation ending in a colon", () => {
  const second = `${"b".repeat(cols - 1)}:`;
  const rows = [first, second, "tail"];
  const url = rows.join("");
  expect([openAt(rows, 11, 1), openAt(rows, 20, 2)]).toEqual([url, url]);
});

it("keeps a short colon-bearing continuation", () => {
  expect(openAt([first, "urn:abc"], 4, 2)).toBe(`${first}urn:abc`);
});

it("excludes text before the URL from the URL length limit", () => {
  const url = `${base}${"a".repeat(1880)}`;
  const rows = rowsOf(`${"P".repeat(179)} ${url}`, 200);
  expect([
    openAt(rows, 191, 1, 200),
    openAt(rows, 10, rows.length, 200),
  ]).toEqual([url, url]);
});

it("opens a URL spanning more than twenty rows from either end", () => {
  const url = `${base}${"a".repeat(1000)}`;
  const rows = rowsOf(url);
  expect([openAt(rows, 11, 1), openAt(rows, 5, rows.length)]).toEqual([
    url,
    url,
  ]);
});

it("opens a wide-glyph URL spanning more rows than the ASCII limit implies", () => {
  const suffix = wide.repeat(1100);
  const firstCount = Math.floor((cols - base.length) / 2);
  const rows = [
    base + suffix.slice(0, firstCount),
    ...rowsOf(suffix.slice(firstCount), cols / 2),
  ];
  expect(openAt(rows, 5, rows.length)).toBe(new URL(base + suffix).href);
});

it("does not append a Windows path on the next line", () => {
  const url = `${base}repo/`;
  expect(
    openAt([`Repo: ${url}`, "C:\\Users\\demo\\project\\file.ts"], 14, 1),
  ).toBe(url);
});

it("does not form a URL when the scheme is embedded in a word", () => {
  expect(
    openAt([`abc${base}`.padEnd(cols, "a"), "tail"], 10, 1),
  ).toBeUndefined();
});

it("keeps a URL under the length limit when its last row also contains a label", () => {
  const url = `${base}${"a".repeat(2020)}`;
  const rows = rowsOf(`${url} ${"L".repeat(159)}`, 200);
  expect(openAt(rows, 10, 1, 200)).toBe(url);
});
