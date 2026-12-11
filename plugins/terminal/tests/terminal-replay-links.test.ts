import { expect, test } from "vitest";
import { TerminalReplayBuffer } from "../src/terminal-replay-buffer";

const report = "\x1b]7;file:///work/first";
const link = "\x1b]8;id=example;https://example.com/docs?value=one;two";
const retained = "x".repeat(999_990) + "LINK LABEL";
const bel = "\x07";
const st = "\x1b\\";

test("carries only the active cwd and OSC 8 target before retained output", () => {
  const buffer = new TerminalReplayBuffer();
  buffer.append(report + st + "\x1b]52;c;ignored" + bel);
  buffer.append(link.slice(0, 12));
  buffer.append(link.slice(12) + bel);
  const cutoff = buffer.nextCursor;
  buffer.append(retained);
  expect(buffer.baseOffset).toBe(cutoff);
  expect(buffer.nextCursor).toBe(cutoff + retained.length);
  expect(buffer.slice(cutoff)).toBe(retained);
  expect(buffer.replay()).toBe(report + bel + link + bel + retained);
});

test.each(["\x1b]8;;" + bel, "\x1bc", "\x1b]8;;https://example.org\x1bc"])(
  "does not restore a hyperlink closed before the cutoff (%j)",
  (close) => {
    const buffer = new TerminalReplayBuffer();
    buffer.append(report + bel + link + bel + close + retained);
    expect(buffer.replay()).toBe(report + bel + retained);
  },
);

test("keeps an incomplete replacement separate from the previous retained context", () => {
  const buffer = new TerminalReplayBuffer();
  const partiallyEvicted = "\x1b]7;file:///work/";
  const remaining = "second" + st + retained.slice(8);
  buffer.append(report + bel + partiallyEvicted + remaining);
  expect(buffer.replay()).toBe(report + bel + partiallyEvicted + remaining);
  expect(buffer.slice(buffer.baseOffset)).toBe(remaining);
});

test("normalizes evicted C1 directory and hyperlink reports", () => {
  const buffer = new TerminalReplayBuffer();
  const c1 = (sequence: string) => "\x9d" + sequence.slice(2) + "\x9c";
  buffer.append(c1(report) + c1(link) + retained);
  expect(buffer.replay()).toBe(report + bel + link + bel + retained);
});
