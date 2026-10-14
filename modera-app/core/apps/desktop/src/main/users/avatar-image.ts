import { BrowserWindow } from "electron";

/** Chromium decodes WebP as well as PNG/JPEG; nativeImage does not on every platform. */
export async function normalizeAvatarImage(bytes: Buffer): Promise<string> {
  if (bytes.length > 5 * 1024 * 1024) throw new Error("头像图片不能超过 5 MB");
  const decoder = new BrowserWindow({
    show: false,
    width: 256,
    height: 256,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  decoder.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  try {
    await decoder.loadURL("data:text/html,<meta charset=utf-8>");
    return await decoder.webContents.executeJavaScript(`(async () => {
      const encoded = ${JSON.stringify(bytes.toString("base64"))};
      const raw = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
      const image = await createImageBitmap(new Blob([raw]));
      try {
        const edge = Math.min(image.width, image.height);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 256;
        const context = canvas.getContext("2d");
        context.drawImage(image, (image.width - edge) / 2, (image.height - edge) / 2, edge, edge, 0, 0, 256, 256);
        return canvas.toDataURL("image/png");
      } finally { image.close(); }
    })()`);
  } catch {
    throw new Error("无法读取头像图片");
  } finally {
    if (!decoder.isDestroyed()) decoder.destroy();
  }
}
