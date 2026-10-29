import { BrowserWindow, dialog, ipcMain, nativeImage } from "electron";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { AttachmentService, MAX_ATTACHMENT_BYTES } from "./attachment-service";
export function registerAttachmentIpc(service: AttachmentService) {
  ipcMain.handle("attachments:extract", (event, input: unknown) => {
    if (
      event.senderFrame !== event.sender.mainFrame ||
      !BrowserWindow.fromWebContents(event.sender)
    )
      throw new Error("Host renderer required");
    return service.extract(z.string().uuid().parse(input));
  });
  ipcMain.handle("attachments:resolve", (_event, input: unknown) =>
    service.resolve(z.array(z.string().uuid()).max(8).parse(input)),
  );
  ipcMain.handle("attachments:thumbnail", async (_event, input: unknown) => {
    const item = await service.get(z.string().uuid().parse(input));
    if (
      !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(
        item.mimeType,
      )
    )
      return null;
    const image = nativeImage.createFromBuffer(await readFile(item.path));
    if (image.isEmpty()) return null;
    const size = image.getSize();
    const scale = Math.min(1, 160 / size.width, 120 / size.height);
    return image
      .resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
      })
      .toDataURL();
  });
  ipcMain.handle("attachments:preview", async (_event, input: unknown) => {
    const item = await service.get(z.string().uuid().parse(input));
    if (
      !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(
        item.mimeType,
      )
    )
      return null;
    const image = nativeImage.createFromBuffer(await readFile(item.path));
    if (image.isEmpty()) return null;
    const size = image.getSize();
    const scale = Math.min(1, 1800 / size.width, 1400 / size.height);
    return image
      .resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
      })
      .toDataURL();
  });
  ipcMain.handle("attachments:pick", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openFile", "multiSelections"],
    });
    if (result.canceled) return [];
    if (result.filePaths.length > 8) throw new Error("Choose at most 8 files");
    return service.importFiles(result.filePaths);
  });
  ipcMain.handle("attachments:upload", async (_event, input: unknown) => {
    const files = z
      .array(
        z
          .object({
            name: z.string().min(1).max(255),
            mimeType: z.string().min(1).max(200).optional(),
            previewText: z.string().max(120).optional(),
            bytes: z
              .instanceof(Uint8Array)
              .refine((v) => v.byteLength <= MAX_ATTACHMENT_BYTES),
          })
          .strict(),
      )
      .max(8)
      .parse(input);
    return service.uploadMany(files);
  });
}
