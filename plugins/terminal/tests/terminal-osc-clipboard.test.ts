import { expect, test, vi } from "vitest";
import {
  createTerminalOscClipboard,
  terminalOscClipboardText,
} from "../ui/terminal-osc-clipboard";

const encode = (text: string) => Buffer.from(text, "utf8").toString("base64");

test("accepts UTF-8 writes and empty selection type, without reading the clipboard", () => {
  expect(terminalOscClipboardText(`;${encode("你好\nworld")}`)).toBe("你好\nworld");
  expect(terminalOscClipboardText("c;?")).toBeUndefined();
  expect(terminalOscClipboardText("invalid;b2s=")).toBeUndefined();
  expect(terminalOscClipboardText("c;not!base64")).toBeUndefined();
  expect(terminalOscClipboardText("c;")).toBeUndefined();
  expect(terminalOscClipboardText(`c;${"a".repeat(128 * 1024 + 1)}`)).toBeUndefined();
});

test("ignores replay, combines pending live writes and respects disabled settings", async () => {
  let enabled = true;
  let replaying = true;
  const write = vi.fn(async (_text: string) => {});
  const blocked = vi.fn();
  const handle = createTerminalOscClipboard({
    enabled: () => enabled,
    replaying: () => replaying,
    write,
    blocked,
    failed: vi.fn(),
  });
  handle("c;" + encode("old output"));
  replaying = false;
  handle("c;" + encode("one"));
  handle("p;" + encode("two"));
  await Promise.resolve();
  expect(write.mock.calls).toEqual([["two"]]);

  handle("c;" + encode("queued before disabling"));
  enabled = false;
  handle("c;" + encode("disabled"));
  handle("c;" + encode("disabled again"));
  await Promise.resolve();
  expect(write).toHaveBeenCalledTimes(1);
  expect(blocked).toHaveBeenCalledTimes(1);
});
