import { clipboard, ClipboardItem, type NativeImage } from "electron";

export function readClipboardText(): Promise<string> {
  return clipboard.readText();
}

export function writeClipboardText(text: string): Promise<void> {
  return clipboard.writeText(text);
}

export function writeClipboardImage(image: NativeImage): Promise<void> {
  const png = new Uint8Array(image.toPNG());
  return clipboard.write([
    new ClipboardItem({
      "image/png": new Blob([png], { type: "image/png" }),
    }),
  ]);
}
