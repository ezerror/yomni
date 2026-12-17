import { Buffer } from "node:buffer";
import type { Attachment, ToolImage } from "./domain";
import type { RunAttachmentPort } from "./run-attachment-port";
import type { RunPersistence } from "./run-persistence";

export function toolImageName(index: number, type: ToolImage["mimeType"]) {
  return `image-${index}${type === "image/jpeg" ? ".jpg" : ".png"}`;
}

/** An optional content owner may be disabled. Preserve the original evidence
 * in that case without repeating the CLI call or sending a second upload. */
export async function storeCliToolImages(
  images: readonly ToolImage[],
  upload: RunAttachmentPort["uploadMany"],
  diagnostics: RunPersistence,
): Promise<readonly Attachment[] | undefined> {
  if (!upload) return;
  try {
    const files = images.map(({ data, mimeType }, index) => ({
      name: toolImageName(index + 1, mimeType),
      mimeType,
      bytes: Buffer.from(data, "base64"),
    }));
    const saved = await upload(files);
    if (saved.length !== files.length || saved.some((file, index) =>
      !file.id || file.mimeType !== files[index]!.mimeType || file.size !== files[index]!.bytes.length))
      throw new Error("Incomplete native tool image upload");
    return saved.map(({ id, name, mimeType, size }) => ({ id, name, mimeType, size }));
  } catch (error) {
    diagnostics.failure("run.save.turn.image.upload", error);
    return;
  }
}
