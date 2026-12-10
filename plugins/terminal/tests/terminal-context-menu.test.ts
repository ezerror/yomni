import type { IBuffer, Terminal } from "@xterm/xterm";
import { expect, test, vi } from "vitest";
import { createTerminalContextMenu } from "../ui/terminal-context-menu";
import { terminalContextText } from "../ui/terminal-context-text";

function buffer(
  rows: { text: string; wrapped?: boolean; wideAtStart?: boolean; padAtEnd?: boolean }[],
  type: "normal" | "alternate" = "normal",
): IBuffer {
  return {
    type,
    baseY: Math.max(0, rows.length - 2),
    length: rows.length,
    getLine(index: number) {
      const row = rows[index];
      if (!row) return undefined;
      return {
        isWrapped: !!row.wrapped,
        getCell(index: number) {
          return {
            getWidth: () => index === 0 && row.wideAtStart ? 2 : 1,
            getChars: () => row.padAtEnd && index === row.text.length - 1 ? "" : row.text[index],
          };
        },
        translateToString: (_trim: boolean, start: number, end: number) =>
          row.text.slice(start, end),
      };
    },
  } as IBuffer;
}

test("copies visible and recent text, joining soft wraps before trimming", () => {
  const normal = buffer([
    ...Array.from({ length: 805 }, (_, index) => ({ text: `x${String(index).padStart(4, "0")}` })),
    { text: "some " },
    { text: "words", wrapped: true },
    { text: "end  ", padAtEnd: true },
    { text: "界", wrapped: true, wideAtStart: true },
    { text: "" },
  ]);
  const alternate = buffer([{ text: "menu " }, { text: "" }], "alternate");
  const text = terminalContextText({
    cols: 5,
    buffer: { normal, alternate, active: alternate },
  } as Pick<Terminal, "buffer" | "cols">);
  expect(text).not.toContain("x0000");
  expect(text).toContain("x0804");
  expect(text).toMatch(/some words\nend 界\nmenu$/);
});

function menuFixture() {
  let available = true;
  const normal = buffer([{ text: "Recent terminal output" }]);
  const terminal = {
    cols: 33,
    buffer: { normal, active: normal },
    getSelection: () => "selected text",
    focus: vi.fn(),
  } as unknown as Terminal;
  const api = {
    menu: {
      show: vi.fn(async () => "copyContext" as string | null),
      dismiss: vi.fn(),
    },
    toast: { show: vi.fn(async () => ({ id: "test", close: async () => {} })) },
  };
  const clipboard = {
    readText: vi.fn(async () => "line one\nline two"),
    writeText: vi.fn(async () => {}),
  };
  const options = {
    locale: () => "en",
    available: () => available,
    canPaste: () => available,
    paste: vi.fn(),
    find: vi.fn(),
    beforeOpen: vi.fn(),
  };
  return {
    api, clipboard, options, deactivate: () => { available = false; },
    menu: createTerminalContextMenu(terminal, api, clipboard, options),
  };
}

test("copy context copies output while Copy uses the selected text", async () => {
  const fixture = menuFixture();
  await fixture.menu.show(12, 24);
  expect(fixture.clipboard.writeText).toHaveBeenLastCalledWith("Recent terminal output");
  fixture.api.menu.show.mockResolvedValueOnce("copy");
  await fixture.menu.show(12, 24);
  expect(fixture.clipboard.writeText).toHaveBeenLastCalledWith("selected text");
});

test("paste uses the terminal's normal paste path while the originating pane is active", async () => {
  const fixture = menuFixture();
  fixture.api.menu.show.mockResolvedValue("paste");
  await fixture.menu.show(12, 24);
  expect(fixture.options.paste).toHaveBeenCalledWith("line one\nline two");

  let finishRead!: (value: string) => void;
  fixture.clipboard.readText.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
  const pending = fixture.menu.show(12, 24);
  await Promise.resolve();
  fixture.deactivate();
  fixture.menu.dismiss();
  finishRead("late clipboard contents");
  await pending;
  expect(fixture.options.paste).toHaveBeenCalledTimes(1);
});
