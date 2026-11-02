import { AsyncLocalStorage } from "node:async_hooks";
import type { BrowserWindow } from "electron";

const windows = new AsyncLocalStorage<BrowserWindow>();

/** Native adapters keep the real IPC window; no window identifier crosses a service payload. */
export function withNativeWindow<T>(window: BrowserWindow, run: () => T): T {
  return windows.run(window, run);
}

export function currentNativeWindow(): BrowserWindow {
  const window = windows.getStore();
  if (!window || window.isDestroyed())
    throw new Error("Open this action in an application window");
  return window;
}
