import { describe, expect, it } from "vitest";
import { windowShortcut } from "../apps/desktop/src/renderer/src/app/window-shortcuts";

const key = {
  key: "n",
  ctrlKey: true,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  repeat: false,
};

describe("window menu shortcuts", () => {
  it.each([
    ["n", "modera:new-conversation"],
    [",", "modera:open-settings"],
    ["b", "modera:toggle-sidebar"],
    ["r", "reload"],
    ["y", "redo"],
    ["`", "modera:toggle-bottom-panel"],
  ])("routes Ctrl+%s to its menu action", (value, action) => {
    expect(windowShortcut({ ...key, key: value })).toBe(action);
    expect(
      windowShortcut({ ...key, key: value, ctrlKey: false, metaKey: true }),
    ).toBe(action);
  });

  it("accepts uppercase keys but leaves native editing and palette keys alone", () => {
    expect(windowShortcut({ ...key, key: "Process", code: "Backquote" })).toBe(
      "modera:toggle-bottom-panel",
    );
    expect(windowShortcut({ ...key, key: "N" })).toBe(
      "modera:new-conversation",
    );
    for (const value of ["a", "z", "k", "p"])
      expect(windowShortcut({ ...key, key: value })).toBeUndefined();
  });

  it.each([
    { ctrlKey: false },
    { altKey: true },
    { shiftKey: true },
    { isComposing: true },
    { repeat: true },
  ])("ignores plain typing, other chords, IME and held keys: %j", (change) => {
    expect(windowShortcut({ ...key, ...change })).toBeUndefined();
  });
});
