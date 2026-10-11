import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AttachmentService } from "../apps/desktop/src/main/extensions/attachment-service";

it("rolls back earlier pasted files when a later upload fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-attachment-batch-"));
  try {
    const attachments = new AttachmentService(join(root, "attachments"));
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
  const root = await mkdtemp(join(tmpdir(), "modera-attachment-pick-"));
  try {
    const source = join(root, "first.txt");
    await writeFile(source, "first");
    const attachments = new AttachmentService(join(root, "attachments"));
    await expect(
      attachments.importFiles([source, join(root, "missing.txt")]),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(join(root, "attachments"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
