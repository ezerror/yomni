import { readFile } from "node:fs/promises";
import type { AttachmentService } from "../extensions/attachment-service";
export function cliImageResolver(attachments: AttachmentService) {
  return async (id: string) => {
    const file = await attachments.get(id);
    if (!["image/png", "image/jpeg"].includes(file.mimeType))
      throw new Error("CLI supports PNG/JPEG images only");
    return {
      path: file.path,
      mimeType: file.mimeType,
      data: (await readFile(file.path)).toString("base64"),
    };
  };
}
export function cliFileResolver(attachments: AttachmentService) {
  return async (id: string) => {
    const file = await attachments.get(id);
    if (
      ![
        "application/pdf",
        "text/plain",
        "text/markdown",
        "application/json",
      ].includes(file.mimeType)
    )
      throw new Error("Unsupported CLI file attachment");
    return {
      path: file.path,
      mimeType: file.mimeType,
      name: file.name,
      size: file.size,
    };
  };
}
