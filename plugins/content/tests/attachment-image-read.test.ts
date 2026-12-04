import { extractAttachmentText } from "../src/attachment-text";
import { expect, it, vi } from "vitest";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachmentService } from "../src/attachment-service";

it("reads a managed model image through a bounded handle", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-image-read-"));
  try {
    const attachments = new AttachmentService(root, extractAttachmentText);
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const item = await attachments.upload("image.png", bytes);
    expect(await attachments.image(item.id)).toEqual({
      mimeType: "image/png",
      data: bytes.toString("base64"),
    });
    expect(await attachments.bytes(item.id)).toEqual({
      bytes: new Uint8Array(bytes),
      mimeType: "image/png",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects an image changed after metadata validation rather than reading arbitrary new bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-image-race-"));
  try {
    const attachments = new AttachmentService(root, extractAttachmentText);
    const item = await attachments.upload(
      "image.png",
      Buffer.from([0x89, 0x50]),
    );
    const originalGet = attachments.get.bind(attachments);
    vi.spyOn(attachments, "get").mockImplementationOnce(async (id) => {
      const resolved = await originalGet(id);
      await appendFile(resolved.path, Buffer.from([0x4e, 0x47]));
      return resolved;
    });
    await expect(attachments.image(item.id)).rejects.toThrow(
      "Attachment data changed",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
