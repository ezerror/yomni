import { describe, expect, it } from "vitest";
import { windowShortcut } from "../src/frontend/app/window-shortcuts";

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
    ["n", "yomni.new-conversation"],
    [",", "yomni.open-settings"],
    ["b", "yomni.toggle-sidebar"],
    ["r", "reload"],
    ["y", "redo"],
    ["`", "yomni.toggle-bottom-panel"],
  ])("routes Ctrl+%s to its menu action", (value, action) => {
    expect(windowShortcut({ ...key, key: value })).toBe(action);
    expect(
      windowShortcut({ ...key, key: value, ctrlKey: false, metaKey: true }),
    ).toBe(action);
  });

  it("accepts uppercase keys but leaves native editing and palette keys alone", () => {
    expect(windowShortcut({ ...key, key: "Process", code: "Backquote" })).toBe(
      "yomni.toggle-bottom-panel",
    );
    expect(windowShortcut({ ...key, key: "N" })).toBe("yomni.new-conversation");
    for (const value of ["a", "z", "k", "p"])
      expect(windowShortcut({ ...key, key: value })).toBeUndefined();
  });

  it.each([
    { defaultPrevented: true },
    { ctrlKey: false },
    { altKey: true },
    { shiftKey: true },
    { isComposing: true },
    { repeat: true },
  ])("ignores plain typing, other chords, IME and held keys: %j", (change) => {
    expect(windowShortcut({ ...key, ...change })).toBeUndefined();
  });

  it.each(["b", "y"])(
    "leaves Ctrl+%s to editors across ShadowRoot boundaries",
    (value) => {
      const host = { tagName: "DIV" } as HTMLElement;
      for (const editor of [
        { tagName: "INPUT" },
        { tagName: "TEXTAREA" },
        { tagName: "DIV", isContentEditable: true },
        { tagName: "DIV", getAttribute: () => "textbox" },
      ]) {
        expect(
          windowShortcut({
            ...key,
            key: value,
            target: host,
            composedPath: () => [editor as unknown as HTMLElement, host],
          }),
        ).toBeUndefined();
      }
      expect(windowShortcut({ ...key, key: value, target: host })).toBe(
        value === "b" ? "yomni.toggle-sidebar" : "redo",
      );
    },
  );
});
