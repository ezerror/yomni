import { expect, it, vi } from "vitest";
import type { NativeImage } from "electron";

const electron = vi.hoisted(() => ({
  readText: vi.fn<() => Promise<string>>(),
  writeText: vi.fn<(text: string) => Promise<void>>(),
  write: vi.fn<(items: unknown[]) => Promise<void>>(),
  items: [] as Record<string, Blob>[],
}));
vi.mock("electron", () => ({
  clipboard: electron,
  ClipboardItem: class {
    constructor(data: Record<string, Blob>) {
      electron.items.push(data);
    }
  },
}));
import {
  readClipboardText,
  writeClipboardImage,
  writeClipboardText,
} from "../src/main/platform/clipboard";

it("preserves asynchronous clipboard text completion, content and failure", async () => {
  electron.readText.mockResolvedValueOnce("Copied text\n原文");
  expect(await readClipboardText()).toBe("Copied text\n原文");
  let finishWrite!: () => void;
  const write = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  electron.writeText.mockReturnValueOnce(write);
  const completion = writeClipboardText("exact text\n原文");
  let settled = false;
  void completion.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(electron.writeText).toHaveBeenLastCalledWith("exact text\n原文");
  finishWrite();
  await completion;
  electron.readText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  await expect(readClipboardText()).rejects.toThrow("Clipboard unavailable");
  electron.writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  await expect(writeClipboardText("text")).rejects.toThrow(
    "Clipboard unavailable",
  );
});

it("writes captured PNG bytes using Electron 44 ClipboardItem and waits for the commit", async () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const image = { toPNG: () => png } as NativeImage;
  let finishWrite!: () => void;
  const write = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  electron.write.mockReturnValueOnce(write);
  const completion = writeClipboardImage(image);
  let settled = false;
  void completion.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(electron.write).toHaveBeenCalledWith([expect.any(Object)]);
  const blob = electron.items.at(-1)!["image/png"]!;
  expect(blob.type).toBe("image/png");
  expect(Buffer.from(await blob.arrayBuffer())).toEqual(png);
  finishWrite();
  await completion;
  electron.write.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  await expect(writeClipboardImage(image)).rejects.toThrow(
    "Clipboard unavailable",
  );
});
