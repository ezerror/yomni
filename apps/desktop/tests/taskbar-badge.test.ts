import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  registerTaskbarBadge,
  taskbarBadgeBitmap,
} from "../src/main/window/taskbar-badge";

const fixture = vi.hoisted(() => {
  const sender = { mainFrame: {} };
  const window = {
    webContents: sender,
    isDestroyed: vi.fn(() => false),
    setOverlayIcon: vi.fn(),
  };
  return {
    sender,
    window,
    handle: vi.fn(),
    fromWebContents: vi.fn(() => window),
    createFromBitmap: vi.fn(() => "badge"),
  };
});
vi.mock("electron", () => ({
  app: { setBadgeCount: vi.fn() },
  BrowserWindow: { fromWebContents: fixture.fromWebContents },
  ipcMain: { handle: fixture.handle },
  nativeImage: { createFromBitmap: fixture.createFromBitmap },
}));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("process", { ...process, platform: "win32" });
});
afterEach(() => vi.unstubAllGlobals());

function handler() {
  registerTaskbarBadge();
  return fixture.handle.mock.calls[0]![1] as (
    event: unknown,
    count: unknown,
  ) => void;
}
const event = { sender: fixture.sender, senderFrame: fixture.sender.mainFrame };

test("Windows badge updates with unread counts, skips duplicates and clears at zero", () => {
  const update = handler();
  update(event, 1);
  update(event, 1);
  update(event, 100);
  update(event, 0);
  expect(fixture.window.setOverlayIcon.mock.calls).toEqual([
    ["badge", "1 个未读对话"],
    ["badge", "100 个未读对话"],
    [null, ""],
  ]);
  expect(fixture.createFromBitmap).toHaveBeenCalledTimes(2);
});

test("only host top frames may set a validated count", () => {
  const update = handler();
  expect(() => update({ ...event, senderFrame: {} }, 1)).toThrow(
    "Host window required",
  );
  for (const count of [-1, 0.5, "1", NaN, Infinity, 1_000_001]) {
    expect(() => update(event, count)).toThrow();
  }
  expect(fixture.window.setOverlayIcon).not.toHaveBeenCalled();
});

test("other platforms do not call the Windows overlay API", () => {
  vi.stubGlobal("process", { ...process, platform: "linux" });
  handler()(event, 1);
  expect(fixture.window.setOverlayIcon).not.toHaveBeenCalled();
});

test("badge bitmap has transparent corners and saturates its label at 99+", () => {
  const bitmap = taskbarBadgeBitmap(1);
  expect(bitmap.length).toBe(64 * 64 * 4);
  expect([...bitmap.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  expect(taskbarBadgeBitmap(100)).toEqual(taskbarBadgeBitmap(999));
  expect(taskbarBadgeBitmap(99)).not.toEqual(taskbarBadgeBitmap(100));
});
