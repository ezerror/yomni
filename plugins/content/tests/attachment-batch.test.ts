import { extractAttachmentText } from "../src/attachment-text";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AttachmentService } from "../src/attachment-service";

it("uploads and resolves all selected files including a file larger than 25 MiB", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-attachment-unrestricted-"));
  try {
    const attachments = new AttachmentService(join(root, "attachments"), extractAttachmentText);
    const files = Array.from({ length: 12 }, (_, index) => ({
      name: `file-${index}.txt`,
      bytes: new Uint8Array(index === 11 ? 26 * 1024 * 1024 : 1),
    }));
    const uploaded = await attachments.uploadMany(files);
    expect(uploaded).toHaveLength(12);
    expect(
      (await attachments.resolve(uploaded.map((file) => file.id))).map(
        (file) => file.size,
      ),
    ).toEqual(files.map((file) => file.bytes.byteLength));
    expect((await attachments.bytes(uploaded[11]!.id)).bytes.byteLength).toBe(
      26 * 1024 * 1024,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rolls back earlier pasted files when a later upload fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-attachment-batch-"));
  try {
    const attachments = new AttachmentService(join(root, "attachments"), extractAttachmentText);
    await expect(
      attachments.uploadMany([
        { name: "first.txt", bytes: new Uint8Array([49]) },
        { name: "../invalid.txt", bytes: new Uint8Array([50]) },
      ]),
    ).rejects.toThrow("Invalid attachment filename");
    expect(await readdir(join(root, "attachments"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rolls back earlier selected files when a later import fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-attachment-pick-"));
  try {
    const source = join(root, "first.txt");
    await writeFile(source, "first");
    const attachments = new AttachmentService(join(root, "attachments"), extractAttachmentText);
    await expect(
      attachments.importFiles([source, join(root, "missing.txt")]),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(join(root, "attachments"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
