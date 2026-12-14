import { expect, it } from "vitest";
import {
  defaultInputPreferences,
  matchesSend,
  parseInputPreferences,
  keyChord,
} from "../src/input-preferences";
const enter = {
  key: "Enter",
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
};
it("handles both Enter modes without stealing Shift+Enter or Alt+Enter", () => {
  for (const send of ["Enter", "Ctrl+Enter"]) {
    expect(matchesSend(enter, send)).toBe(send === "Enter");
    for (const mod of ["ctrlKey", "metaKey"]) {
      expect(matchesSend({ ...enter, [mod]: true }, send)).toBe(
        send === "Ctrl+Enter",
      );
      expect(matchesSend({ ...enter, [mod]: true, shiftKey: true }, send)).toBe(
        false,
      );
    }
    expect(matchesSend({ ...enter, altKey: true }, send)).toBe(false);
  }
});
it("normalizes shortcut modifiers and recovers from conflicting persisted bindings", () => {
  expect(keyChord({ ...enter, key: "j", shiftKey: true, metaKey: true })).toBe(
    "Ctrl+Shift+J",
  );
  expect(parseInputPreferences("invalid")).toEqual(defaultInputPreferences);
  expect(
    parseInputPreferences(JSON.stringify({ newChat: "Ctrl+K", voice: false })),
  ).toEqual({ ...defaultInputPreferences, voice: false });
  expect(
    parseInputPreferences(
      JSON.stringify({ sidebar: "Ctrl+V", palette: "Ctrl+J", follow: false }),
    ),
  ).toEqual({ ...defaultInputPreferences, palette: "Ctrl+J", follow: false });
});
