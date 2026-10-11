import { expect, test, vi } from "vitest";
import {
  clampDetailWidth,
  DEFAULT_DETAIL_WIDTH,
  detailBounds,
  detailWidthKey,
  readDetailWidth,
  saveDetailWidth,
} from "../apps/desktop/src/renderer/src/features/chat/workbench-detail-layout";

test("detail sizing follows the actual workspace and leaves a usable graph", () => {
  expect(detailBounds(760).narrow).toBe(true);
  expect(clampDetailWidth(480, 500)).toBe(476);
  expect(clampDetailWidth(480, 0)).toBe(0);
  expect(clampDetailWidth(900, 1000)).toBe(644);
  expect(clampDetailWidth(10, 1000)).toBe(360);
  expect(clampDetailWidth(480, 1400)).toBe(480);
  expect(clampDetailWidth(Infinity, 1400)).toBe(480);
  expect(clampDetailWidth(5000, 4000)).toBe(1600);
  expect(detailBounds(Number.NaN).narrow).toBe(true);
});

test("detail preference is scoped and restored without persisting temporary window clamping", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  try {
    const key = detailWidthKey("p", "view");
    expect(detailWidthKey("a:b", "c")).not.toBe(detailWidthKey("a", "b:c"));
    expect(readDetailWidth(key)).toBe(DEFAULT_DETAIL_WIDTH);
    saveDetailWidth(key, 600.4);
    expect(readDetailWidth(key)).toBe(600);
    expect(readDetailWidth(detailWidthKey("other", "view"))).toBe(480);
    expect(readDetailWidth(detailWidthKey("p", "other"))).toBe(480);
    expect(clampDetailWidth(readDetailWidth(key), 800)).toBe(444);
    expect(readDetailWidth(key)).toBe(600);
    for (const invalid of [
      "NaN",
      "Infinity",
      "-1",
      "0",
      "359",
      "1601",
      " ".repeat(13),
      "{}",
    ]) {
      data.set(key, invalid);
      expect(readDetailWidth(key)).toBe(480);
    }
    for (const invalid of [NaN, Infinity, 10, 2000])
      expect(() => saveDetailWidth(key, invalid)).toThrow(
        "Invalid detail width",
      );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("storage errors cannot be mistaken for a saved preference", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("Unavailable");
    },
    setItem: () => {
      throw new Error("Unavailable");
    },
  });
  try {
    expect(readDetailWidth("key")).toBe(480);
    expect(() => saveDetailWidth("key", 500)).toThrow("Unavailable");
  } finally {
    vi.unstubAllGlobals();
  }
});
