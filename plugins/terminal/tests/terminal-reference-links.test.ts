import { createRequire } from "node:module";
import type { ILink, ILinkProvider, Terminal } from "@xterm/xterm";
import { expect, test, vi } from "vitest";
import { terminalReference, terminalReferences, terminalReferenceTabId } from "../shared/terminal-reference";
import { createTerminalLinkActions, type TerminalLinkApi } from "../ui/terminal-link-actions";
import { terminalOscTarget, terminalOutputLinks } from "../ui/terminal-links";

const tabId = "ab12cd34-de56-4f78-9abc-de0123456789";
const reference = terminalReference(tabId);

test("recognizes only complete terminal references in output and OSC 8", () => {
  expect(terminalReferenceTabId(reference.toUpperCase())).toBe(tabId);
  expect(terminalReferenceTabId(reference + "\n")).toBeUndefined();
  expect(terminalOscTarget(reference)).toEqual({ kind: "terminal", reference });
  const input = `终端（${reference}）。 prefix-${reference} ./${reference} ${reference}.log`;
  const matches = [...terminalReferences(input)];
  expect(matches).toHaveLength(1);
  expect(input.slice(matches[0]?.start, matches[0]?.end)).toBe(reference);
});

test("maps wide prose and soft wraps to exact terminal reference hit regions", async () => {
  vi.stubGlobal("self", globalThis);
  const { Terminal: Xterm } = createRequire(import.meta.url)("@xterm/xterm") as typeof import("@xterm/xterm");
  const terminal = new Xterm({ cols: 32, rows: 5, allowProposedApi: true });
  const activated = vi.fn();
  let provider: ILinkProvider;
  const registration = terminalOutputLinks({
    buffer: terminal.buffer,
    registerLinkProvider(value) {
      provider = value;
      return { dispose() {} };
    },
  } as Terminal, activated);

  const write = (text: string) => new Promise<void>((done) => terminal.write(text, done));
  const at = (row: number) => {
    let result: ILink[] | undefined;
    provider.provideLinks(row, (links) => { result = links; });
    return result;
  };

  try {
    await write(`看（${reference}），然后打开 ./note.ts`);
    expect(at(1)?.filter(({ text }) => text === reference)).toEqual([
      expect.objectContaining({ range: { start: { x: 5, y: 1 }, end: { x: 32, y: 1 } } }),
    ]);
    const lastPiece = at(2)?.find(({ text }) => text === reference);
    expect(lastPiece?.range).toEqual({ start: { x: 1, y: 2 }, end: { x: 13, y: 2 } });
    const click = {} as MouseEvent;
    lastPiece?.activate(click, reference);
    expect(activated).toHaveBeenCalledWith(click, { kind: "terminal", reference }, 0, 4);

    await write("\x1b[?1049h");
    lastPiece?.activate(click, reference);
    expect(activated).toHaveBeenCalledOnce();
  } finally {
    registration.dispose();
    terminal.dispose();
    vi.unstubAllGlobals();
  }
});

test("focus and copy actions keep the attached source tab separate from the printed reference", async () => {
  vi.stubGlobal("navigator", { platform: "Win32" });
  const sourceTab = "98765432-a1b2-4c3d-8e9f-123456789abc";
  const execute = vi.fn(async (_id: string, _input: unknown) => ({ opened: true }));
  const show = vi.fn<NonNullable<TerminalLinkApi["menu"]>["show"]>(async () => "copyReference");
  const api: TerminalLinkApi = {
    command: {
      isAvailable: async () => true,
      onChanged: () => () => {},
      async execute<T>(id: string, input: unknown) { return await execute(id, input) as T; },
    },
    toast: { show: vi.fn(async () => ({ id: "test", close: async () => {} })) },
    menu: { show, dismiss: vi.fn() },
  };
  const terminal = { hasSelection: () => false, focus: vi.fn() } as unknown as Terminal;
  const clipboard = { writeText: vi.fn(async () => {}) };
  const links = createTerminalLinkActions(terminal, api, clipboard, () => ({
    tabId: sourceTab,
    locale: "en",
    clickBehavior: "actions",
    middleClickBehavior: "open",
    browserPreference: { openInYomni: true, shiftOpensOther: false },
  }));
  const target = { kind: "terminal", reference } as const;
  const click = { button: 0, preventDefault: vi.fn() } as unknown as MouseEvent;

  try {
    await links.activate(click, target);
    expect(show.mock.calls[0]?.[0].items.map(({ label }) => label))
      .toEqual(["Focus terminal", "Copy reference"]);
    expect(clipboard.writeText).toHaveBeenCalledWith(reference);
    expect(execute).not.toHaveBeenCalled();

    await links.activate({ ...click, ctrlKey: true } as MouseEvent, target);
    expect(execute).toHaveBeenCalledExactlyOnceWith("yomni.terminal.reference.focus", {
      source: { tabId: sourceTab },
      reference,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
