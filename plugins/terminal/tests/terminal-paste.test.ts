import { expect, it, vi } from "vitest";
import { createTerminalPaste } from "../ui/terminal-paste";

function fixture(bracketedPasteMode = true) {
  return { modes: { bracketedPasteMode }, input: vi.fn(), paste: vi.fn() };
}

// ORCA: src/renderer/src/components/terminal-pane/input/paste/terminal-bracketed-paste.test.ts.
it("ORCA terminal paste preserves Windows input-record drafts in one write", () => {
  const terminal = fixture(false);
  const draft = "\nfirst\r\nsecond\x1b[201~";
  createTerminalPaste(terminal, "escape-return", true).paste(draft);
  expect(terminal.input.mock.calls).toEqual([
    ["\x1b\rfirst\x1b\rsecond␛[201~"],
  ]);
  expect(terminal.paste).not.toHaveBeenCalled();

  terminal.input.mockClear();
  createTerminalPaste(terminal, "csi-u", true).paste(draft);
  expect(terminal.input.mock.calls).toEqual([
    ["\x1b[13;2ufirst\x1b[13;2usecond␛[201~"],
  ]);
});

it("ORCA terminal paste ignores a partial mode announcement from before Ctrl+C", () => {
  const terminal = fixture();
  const paste = createTerminalPaste(terminal, undefined, false);
  paste.output("\x1b[?20");
  paste.input("\x03");
  paste.output("04h");
  paste.paste("work in progress");
  expect(terminal.input.mock.calls).toEqual([["work in progress"]]);
  expect(terminal.paste).not.toHaveBeenCalled();
});

it("ORCA terminal paste resumes framing after a split compound mode announcement", () => {
  const terminal = fixture();
  const paste = createTerminalPaste(terminal, undefined, false);
  paste.input("\x03");
  paste.output("\x1b[?25;1000;1002;1003;1004;1006;20");
  paste.output("04h");
  paste.paste("next command");
  expect(terminal.paste.mock.calls).toEqual([["next command"]]);
  expect(terminal.input).not.toHaveBeenCalled();
});

it("protects an agent draft when paste mode is missing while leaving a regular shell to xterm", () => {
  const terminal = fixture(false);
  const draft = "first\nsecond\x1b[201~";
  createTerminalPaste(terminal, "csi-u", false).paste(draft);
  expect(terminal.input.mock.calls).toEqual([
    ["\x1b[200~first\rsecond␛[201~\x1b[201~"],
  ]);
  createTerminalPaste(terminal, undefined, false).paste(draft);
  expect(terminal.paste.mock.calls).toEqual([[draft]]);
});
