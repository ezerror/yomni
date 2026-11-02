import { app, BrowserWindow, ipcMain, nativeImage } from "electron";
import { z } from "zod";

const glyphs: Record<string, readonly string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "10000", "11110", "00001", "00001", "11110"],
  "6": ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
};

export function taskbarBadgeBitmap(count: number): Buffer {
  // Electron bitmap buffers use premultiplied BGRA on Windows.
  const size = 64;
  const bitmap = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - 31.5, y - 31.5) > 31) continue;
      bitmap.set([60, 60, 220, 255], (y * size + x) * 4);
    }
  }
  const label = count > 99 ? "99+" : String(count);
  const scale = label.length === 1 ? 6 : label.length === 2 ? 4 : 3;
  const left = Math.floor((size - (label.length * 6 - 1) * scale) / 2);
  const top = Math.floor((size - 7 * scale) / 2);
  [...label].forEach((char, index) => {
    glyphs[char]!.forEach((row, y) => {
      [...row].forEach((pixel, x) => {
        if (pixel !== "1") return;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const offset =
              ((top + y * scale + dy) * size +
                left +
                index * 6 * scale +
                x * scale +
                dx) *
              4;
            bitmap.set([255, 255, 255, 255], offset);
          }
        }
      });
    });
  });
  return bitmap;
}

const previous = new WeakMap<BrowserWindow, string>();
export function setTaskbarBadge(
  window: BrowserWindow,
  count: number,
  description = String(count),
): void {
  const key = JSON.stringify([count, description]);
  if (previous.get(window) === key) return;
  if (process.platform !== "win32") app.setBadgeCount(count);
  else
    window.setOverlayIcon(
      count === 0
        ? null
        : nativeImage.createFromBitmap(taskbarBadgeBitmap(count), {
            width: 64,
            height: 64,
          }),
      count === 0 ? "" : description,
    );
  previous.set(window, key);
}

export function registerTaskbarBadge(): void {
  ipcMain.handle("desktop-shell:unread-count", (event, input: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (
      !window ||
      window.isDestroyed() ||
      window.webContents !== event.sender ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    const count = z.number().int().nonnegative().max(1_000_000).parse(input);
    setTaskbarBadge(window, count, `${count} 个未读对话`);
  });
}
