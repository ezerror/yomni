import type { IBuffer, Terminal } from "@xterm/xterm";
import type { NativeMenuApi } from "@yomni/contracts/native-menu";
import { expect, test, vi } from "vitest";
import { createTerminalContextMenu } from "../ui/terminal-context-menu";
import { terminalContextText } from "../ui/terminal-context-text";
import { trimTerminalSelection } from "../ui/terminal-selection-text";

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

function menuFixture(
  withDrafts = true,
  terminalReference?: () => string | undefined,
  actions: Partial<Pick<Parameters<typeof createTerminalContextMenu>[3], "canSplit" | "split" | "canRestart" | "restart" | "locale" | "retained" | "retain">> = {},
) {
  let available = true;
  let trimSelection = true;
  const normal = buffer([{ text: "Recent terminal output" }]);
  const terminal = {
    cols: 33,
    buffer: { normal, active: normal },
    getSelection: vi.fn(() => "selected text"),
    clearSelection: vi.fn(),
    focus: vi.fn(),
  };
  const call = vi.fn(async (_alias: string, _method: string, _input: unknown) => ({
    status: "staged",
  }));
  const api = {
    menu: {
      show: vi.fn<NativeMenuApi["show"]>(async () => "copyContext"),
      dismiss: vi.fn(),
    },
    toast: { show: vi.fn(async () => ({ id: "test", close: async () => {} })) },
    services: withDrafts
      ? { call: async <Result>(alias: string, method: string, input: unknown) =>
          (await call(alias, method, input)) as Result }
      : undefined,
  };
  const clipboard = {
    readText: vi.fn(async () => "line one\nline two"),
    writeText: vi.fn(async () => {}),
  };
  const options = {
    locale: () => "en",
    available: () => available,
    selectionText: (text: string) => trimSelection ? trimTerminalSelection(text) : text,
    terminalReference,
    canPaste: () => available,
    paste: vi.fn(),
    find: vi.fn(),
    canClear: () => available,
    clear: vi.fn(),
    beforeOpen: vi.fn(),
    ...actions,
  };
  return {
    api, call, clipboard, options, terminal, deactivate: () => { available = false; },
    keepSelectionPadding: () => { trimSelection = false; },
    menu: createTerminalContextMenu(terminal as unknown as Terminal, api, clipboard, options),
  };
}

test.each([
  ["splitRight", "horizontal"],
  ["splitDown", "vertical"],
] as const)("routes %s to the originating terminal's split action", async (action, axis) => {
  const split = vi.fn(async (_axis: "horizontal" | "vertical") => {});
  const fixture = menuFixture(true, undefined, { canSplit: () => true, split });
  fixture.api.menu.show.mockResolvedValueOnce(action);
  await fixture.menu.show(12, 24);
  expect(fixture.api.menu.show.mock.calls[0]?.[0].items).toContainEqual({
    id: "split", label: "Split Terminal", children: [
      { id: "splitRight", label: "Split Right" },
      { id: "splitDown", label: "Split Down" },
    ],
  });
  expect(split).toHaveBeenCalledExactlyOnceWith(axis);
});

test("shows a per-shell retention action in English and Chinese and rechecks the current terminal", async () => {
  let enabled: boolean | undefined;
  let locale = "en";
  const retain = vi.fn(async (next: boolean) => { enabled = next; });
  const fixture = menuFixture(true, undefined, { retained: () => enabled, retain, locale: () => locale });
  fixture.api.menu.show.mockResolvedValue("retain");
  await fixture.menu.show(12, 24);
  expect(fixture.api.menu.show.mock.calls[0]?.[0].items.some((item) => item.id === "retain")).toBe(false);
  expect(retain).not.toHaveBeenCalled();
  enabled = false;
  await fixture.menu.show(12, 24);
  expect(fixture.api.menu.show.mock.calls[1]?.[0].items).toContainEqual({ id: "retain", label: "Keep After Restart" });
  expect(retain).toHaveBeenCalledExactlyOnceWith(true);
  locale = "zh-CN";
  await fixture.menu.show(12, 24);
  expect(fixture.api.menu.show.mock.calls[2]?.[0].items).toContainEqual({ id: "retain", label: "退出时关闭终端" });
  expect(retain).toHaveBeenLastCalledWith(false);
  fixture.api.menu.show.mockImplementationOnce(async () => {
    enabled = undefined;
    return "retain";
  });
  await fixture.menu.show(12, 24);
  expect(retain).toHaveBeenCalledTimes(2);
});

test("a failed retention change has a localized next step and leaves the action available", async () => {
  const fixture = menuFixture(true, undefined, {
    locale: () => "zh-CN",
    retained: () => false,
    retain: async () => { throw new Error("internal detail"); },
  });
  fixture.api.menu.show.mockResolvedValue("retain");
  await fixture.menu.show(12, 24);
  expect(fixture.api.toast.show).toHaveBeenCalledExactlyOnceWith({
    level: "error", text: "未能更改此终端的保留设置，请检查账号和本地存储后重试。",
  });
});

test("offers restart only when an exited shell is eligible and rechecks before activation", async () => {
  let eligible = false;
  const restart = vi.fn(async () => {});
  const fixture = menuFixture(true, undefined, { canRestart: () => eligible, restart });
  fixture.api.menu.show.mockResolvedValue("restart");
  await fixture.menu.show(12, 24);
  expect(fixture.api.menu.show.mock.calls[0]?.[0].items.some((item) => item.id === "restart")).toBe(false);
  expect(restart).not.toHaveBeenCalled();

  eligible = true;
  await fixture.menu.show(12, 24);
  expect(fixture.api.menu.show.mock.calls[1]?.[0].items).toContainEqual({
    id: "restart", label: "Restart Terminal",
  });
  expect(restart).toHaveBeenCalledOnce();

  fixture.api.menu.show.mockImplementationOnce(async () => {
    eligible = false;
    return "restart";
  });
  await fixture.menu.show(12, 24);
  expect(restart).toHaveBeenCalledOnce();
});

test("does not split after the originating shell exits or the pane loses availability", async () => {
  let alive = true;
  const split = vi.fn(async (_axis: "horizontal" | "vertical") => {});
  const fixture = menuFixture(true, undefined, { canSplit: () => alive, split });
  fixture.api.menu.show.mockImplementationOnce(async () => {
    alive = false;
    return "splitRight";
  });
  await fixture.menu.show(12, 24);
  expect(split).not.toHaveBeenCalled();

  await fixture.menu.show(12, 24);
  expect(fixture.api.menu.show.mock.calls[1]?.[0].items.some((item) => item.id === "split")).toBe(false);
  alive = true;
  fixture.api.menu.show.mockImplementationOnce(async () => {
    fixture.deactivate();
    return "splitDown";
  });
  await fixture.menu.show(12, 24);
  expect(split).not.toHaveBeenCalled();
});

test.each(["restart", "splitRight"] as const)("reports %s failures without exposing process errors", async (action) => {
  const fail = vi.fn(async () => { throw new Error("internal process details"); });
  const fixture = menuFixture(true, undefined, {
    canSplit: () => true, split: fail, canRestart: () => true, restart: fail,
    locale: () => "zh-CN",
  });
  fixture.api.menu.show.mockResolvedValueOnce(action);
  await fixture.menu.show(12, 24);
  expect(fail).toHaveBeenCalledOnce();
  expect(fixture.api.toast.show).toHaveBeenCalledExactlyOnceWith({
    level: "error", text: expect.stringMatching(/[\u4e00-\u9fff]/),
  });
  expect(fixture.api.toast.show).not.toHaveBeenCalledWith(expect.objectContaining({
    text: expect.stringContaining("internal process"),
  }));
});

test("copies only the reference of the terminal that opened the menu", async () => {
  let reference = "term_ab12cd34-de56-4f78-9abc-de0123456789";
  const fixture = menuFixture(true, () => reference);
  fixture.api.menu.show.mockResolvedValueOnce("copyReference");
  await fixture.menu.show(12, 24);
  expect(fixture.api.menu.show.mock.calls[0]?.[0].items).toContainEqual({
    id: "copyReference", label: "Copy Terminal Reference",
  });
  expect(fixture.clipboard.writeText).toHaveBeenLastCalledWith(reference);

  fixture.api.menu.show.mockImplementationOnce(async () => {
    reference = "term_98765432-a1b2-4c3d-8e9f-123456789abc";
    return "copyReference";
  });
  await fixture.menu.show(12, 24);
  expect(fixture.clipboard.writeText).toHaveBeenCalledOnce();
});

test("copy context copies output while Copy uses the selected text", async () => {
  const fixture = menuFixture();
  await fixture.menu.show(12, 24);
  expect(fixture.clipboard.writeText).toHaveBeenLastCalledWith("Recent terminal output");
  fixture.api.menu.show.mockResolvedValueOnce("copy");
  await fixture.menu.show(12, 24);
  expect(fixture.clipboard.writeText).toHaveBeenLastCalledWith("selected text");
});

test.each([
  ["  command\r\n    输出\r\n \r\n  done\r\n", "command\r\n  输出\r\n\r\ndone\r\n"],
  ["part of line\n  indented", "part of line\n  indented"],
  ["  \r\n    ", "  \r\n    "],
  ["   one row  ", "one row  "],
  ["\tindented\n    aligned", "\tindented\n    aligned"],
])("trims only shared terminal spaces in %j", (selected, expected) => {
  expect(trimTerminalSelection(selected)).toBe(expected);
});

test("the selection preference applies to copy, right-click copy and chat drafts", async () => {
  const fixture = menuFixture();
  const selected = "  top\n    nested";
  fixture.terminal.getSelection.mockReturnValue(selected);

  fixture.api.menu.show.mockResolvedValueOnce("copy");
  await fixture.menu.show(12, 24);
  expect(fixture.clipboard.writeText).toHaveBeenLastCalledWith("top\n  nested");
  await fixture.menu.copyOrPaste();
  expect(fixture.clipboard.writeText).toHaveBeenLastCalledWith("top\n  nested");
  expect(fixture.terminal.clearSelection).toHaveBeenCalledOnce();

  fixture.api.menu.show.mockResolvedValue("addToChat");
  await fixture.menu.show(12, 24);
  expect(fixture.call).toHaveBeenLastCalledWith(
    "composerDraftEdits", "apply", { text: "Terminal output\n\n```\ntop\n  nested\n```" },
  );
  fixture.keepSelectionPadding();
  await fixture.menu.show(12, 24);
  expect(fixture.call).toHaveBeenLastCalledWith(
    "composerDraftEdits", "apply", { text: "Terminal output\n\n```\n  top\n    nested\n```" },
  );
  await fixture.menu.copySelection(selected);
  expect(fixture.clipboard.writeText).toHaveBeenLastCalledWith(selected);
});

test("adds only the terminal selection as an unsent code block in the bound draft", async () => {
  const fixture = menuFixture();
  fixture.api.menu.show.mockResolvedValueOnce("addToChat");
  fixture.terminal.getSelection.mockReturnValueOnce("  selected\n```\n");
  await fixture.menu.show(12, 24, true);
  expect(fixture.call).toHaveBeenCalledExactlyOnceWith(
    "composerDraftEdits",
    "apply",
    { text: "Terminal output\n\n````\n  selected\n```\n````" },
  );
  expect(fixture.api.toast.show).toHaveBeenCalledWith({ text: "Added to the conversation draft.", level: "success" });
  expect(fixture.clipboard.writeText).not.toHaveBeenCalled();
  expect(fixture.terminal.clearSelection).not.toHaveBeenCalled();
});

test("offers draft editing only for selected text when the frontend has services", async () => {
  const available = menuFixture();
  const withoutServices = menuFixture(false);
  available.terminal.getSelection.mockReturnValue("   ");
  for (const fixture of [available, withoutServices]) {
    await fixture.menu.show(12, 24);
    const items = fixture.api.menu.show.mock.calls[0]?.[0].items;
    expect(items?.some((item) => item.id === "addToChat")).toBe(false);
    expect(fixture.call).not.toHaveBeenCalled();
  }
});

test("keeps oversized selections and unavailable drafts out of the success path", async () => {
  const fixture = menuFixture();
  fixture.api.menu.show.mockResolvedValue("addToChat");
  fixture.terminal.getSelection.mockReturnValueOnce("x".repeat(96_000));
  await fixture.menu.show(12, 24);
  expect(fixture.call).not.toHaveBeenCalled();
  expect(fixture.api.toast.show).toHaveBeenLastCalledWith({ text: "Choose a shorter terminal selection.", level: "info" });

  fixture.call.mockRejectedValueOnce(new Error("service unavailable"));
  await fixture.menu.show(12, 24);
  expect(fixture.api.toast.show).toHaveBeenLastCalledWith({
    text: "Could not add to the draft. Open the conversation and try again.",
    level: "error",
  });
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

test("right-click copies existing selection and pastes when the terminal has no selection", async () => {
  const fixture = menuFixture();
  await fixture.menu.copyOrPaste();
  expect(fixture.clipboard.writeText).toHaveBeenCalledWith("selected text");
  expect(fixture.terminal.clearSelection).toHaveBeenCalledOnce();
  expect(fixture.clipboard.readText).not.toHaveBeenCalled();

  fixture.terminal.getSelection.mockReturnValue("");
  await fixture.menu.copyOrPaste();
  expect(fixture.options.paste).toHaveBeenCalledWith("line one\nline two");
  expect(fixture.api.menu.show).not.toHaveBeenCalled();
});

test("right-click keeps the selection after a failed copy or when the selection changes", async () => {
  const fixture = menuFixture();
  fixture.clipboard.writeText.mockRejectedValueOnce(new Error("clipboard unavailable"));
  await fixture.menu.copyOrPaste();
  expect(fixture.terminal.clearSelection).not.toHaveBeenCalled();

  fixture.clipboard.writeText.mockImplementationOnce(async () => {
    fixture.terminal.getSelection.mockReturnValue("another selection");
  });
  await fixture.menu.copyOrPaste();
  expect(fixture.terminal.clearSelection).not.toHaveBeenCalled();
});
