import { dialog, ipcMain } from "electron";
import { z } from "zod";
import { AttachmentService, MAX_ATTACHMENT_BYTES } from "./attachment-service";
export function registerAttachmentIpc(service: AttachmentService) {
  ipcMain.handle("attachments:pick", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openFile", "multiSelections"],
    });
    if (result.canceled) return [];
    if (result.filePaths.length > 8) throw new Error("Choose at most 8 files");
    return Promise.all(
      result.filePaths.map((path) => service.importFile(path)),
    );
  });
  ipcMain.handle("attachments:upload", async (_event, input: unknown) => {
    const files = z
      .array(
        z
          .object({
            name: z.string().min(1).max(255),
            bytes: z
              .instanceof(Uint8Array)
              .refine((v) => v.byteLength <= MAX_ATTACHMENT_BYTES),
          })
          .strict(),
      )
      .max(8)
      .parse(input);
    return Promise.all(
      files.map((file) => service.upload(file.name, file.bytes)),
    );
  });
}
