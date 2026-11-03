import { AsyncLocalStorage } from "node:async_hooks";
import type { BrowserWindow } from "electron";

const windows = new AsyncLocalStorage<BrowserWindow>();

/** Native adapters keep the real IPC window; no window identifier crosses a service payload. */
export function withNativeWindow<T>(window: BrowserWindow, run: () => T): T {
  return windows.run(window, run);
}

export function currentNativeWindow(): BrowserWindow {
  const window = findNativeWindow();
  if (!window) throw new Error("Open this action in an application window");
  return window;
}

export function findNativeWindow(): BrowserWindow | undefined {
  const window = windows.getStore();
  return window && !window.isDestroyed() ? window : undefined;
}
