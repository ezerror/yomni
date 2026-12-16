import { createRequire } from "node:module";
import type { ILinkProvider } from "@xterm/xterm";
import { afterEach, expect, it, vi } from "vitest";
import { terminalHttpLinks } from "../ui/terminal-links";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  vi.unstubAllGlobals();
});

const head = "http://127.0.0.1:12000/".padEnd(137, "p");
const tail = "continuation";
async function reflow(lines: string[], initial = 141, animated = false) {
  vi.stubGlobal("self", globalThis);
  const { Terminal } = createRequire(import.meta.url)(
    "@xterm/xterm",
  ) as typeof import("@xterm/xterm");
  const term = new Terminal({
    cols: initial,
    rows: 10,
    allowProposedApi: true,
  });
  const providers: ILinkProvider[] = [];
  vi.spyOn(term, "registerLinkProvider").mockImplementation((provider) => {
    providers.push(provider);
    return { dispose() {} };
  });
  let opened: string | undefined;
  const addon = terminalHttpLinks((_event, url) => {
    opened = url;
  });
  term.loadAddon(addon);
  cleanup.push(() => term.dispose());
  await new Promise<void>((resolve) =>
    term.write(lines.join("\r\n") + "\r\n", resolve),
  );
  if (animated)
    for (const width of [138, 130, 126, 121, 113, 106, 100, 96, 86, 84, 83])
      term.resize(width, 10);
  term.resize(82, 10);
  expect(term.buffer.active.getLine(1)?.isWrapped).toBe(true);
  return (y: number) => {
    opened = undefined;
    for (const provider of providers) {
      provider.provideLinks(y, (links) => {
        const link = links?.find(
          ({ range }) => range.start.y <= y && range.end.y >= y,
        );
        link?.activate({} as MouseEvent, link.text);
      });
      if (opened) break;
    }
    return opened;
  };
}

it.each([false, true])(
  "keeps a padded TUI URL clickable after reflow, animated=%s",
  async (animated) => {
    const click = await reflow(
      ["  " + head + "  ", "  " + tail + "  "],
      141,
      animated,
    );
    expect([click(1), click(2), click(3)]).toEqual(Array(3).fill(head + tail));
  },
);

it("handles two soft-wrapped padded rows before a short final fragment", async () => {
  const middle = "m".repeat(137);
  const click = await reflow([
    "  " + head + "  ",
    "  " + middle + "  ",
    "  " + tail + "  ",
  ]);
  expect([1, 2, 3, 4, 5].map(click)).toEqual(
    Array(5).fill(head + middle + tail),
  );
});

it.each([
  ["terminal padding", 141, "", "  " + tail, undefined],
  ["shorter line", 150, "  ", "  " + tail, undefined],
  ["mismatched indent", 141, "  ", " " + tail, undefined],
  ["label", 141, "  ", "  Description: more", undefined],
  [
    "another URL",
    141,
    "  ",
    "  https://second.example/a",
    "https://second.example/a",
  ],
] as const)(
  "does not join %s after a resize",
  async (_reason, initial, padding, next, expected) => {
    const click = await reflow(["  " + head + padding, next], initial);
    expect(click(1)).toBe(head);
    expect(click(3)).toBe(expected);
  },
);
