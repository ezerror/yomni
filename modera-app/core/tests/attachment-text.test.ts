import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { expect, test } from "vitest";
import { AttachmentService } from "../apps/desktop/src/main/extensions/attachment-service";
import {
  extractAttachmentText,
  MAX_EXTRACTED_CHARS,
} from "../apps/desktop/src/main/extensions/attachment-text";
import { makePdf as pdf, makeDocx as docx } from "./attachment-files";

test("native reads pass cancellation to extraction and cancelled results never populate the cache", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-extracted-cancel-"));
  try {
    const controller = new AbortController();
    let calls = 0;
    const service = new AttachmentService(
      root,
      async (metadata, bytes, signal) => {
        calls++;
        if (calls === 1) {
          expect(signal).toBe(controller.signal);
          controller.abort();
        }
        return extractAttachmentText(metadata, bytes);
      },
    );
    const attachment = await service.upload(
      "Evidence.txt",
      Buffer.from("Actual source"),
    );
    await expect(
      service.read(attachment.id, 0, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await service.extract(attachment.id)).toMatchObject({
      text: "Actual source",
    });
    expect(calls).toBe(2);
    await service.extract(attachment.id);
    expect(calls).toBe(2);
    await expect(
      service.extract(attachment.id, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native attachment text has provenance and does not expose a file path", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-extracted-"));
  try {
    const service = new AttachmentService(root);
    const attachment = await service.upload(
      "Evidence.txt",
      Buffer.from("Verified evidence"),
    );
    const result = await service.extract(attachment.id);
    expect(result).toMatchObject({
      attachment,
      text: "Verified evidence",
      format: "text",
      truncated: false,
      warnings: [],
    });
    expect(result.revision).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(result)).not.toContain(root);
    expect((await service.extract(attachment.id)).revision).toBe(
      result.revision,
    );
    await writeFile(join(root, attachment.id, "data"), "Revised! evidence");
    expect((await service.extract(attachment.id)).revision).not.toBe(
      result.revision,
    );
    const text = (await service.read(attachment.id)) as any;
    expect(text).toMatchObject({
      offsetUnit: "utf16-code-units",
      content: "Revised! evidence",
      nextOffset: null,
      format: "text",
    });
    await expect(service.read(attachment.id, -1)).rejects.toThrow(
      "Invalid attachment text offset",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("PDF parser extracts page-aware actual text and rejects image-only or malformed PDFs", async () => {
  const metadata = {
    id: "pdf",
    name: "Evidence.pdf",
    mimeType: "application/pdf",
    size: 0,
  };
  expect(
    await extractAttachmentText(metadata, pdf("Verified PDF evidence")),
  ).toMatchObject({
    format: "pdf",
    pages: 1,
    text: "[Page 1]\nVerified PDF evidence",
    truncated: false,
  });
  await expect(extractAttachmentText(metadata, pdf(""))).rejects.toThrow(
    "OCR or visual recognition",
  );
  await expect(
    extractAttachmentText(metadata, Buffer.from("not a PDF")),
  ).rejects.toThrow();
});

test("DOCX extracts text without HTML execution and rejects compressed expansion beyond its budget", async () => {
  const metadata = {
    id: "docx",
    name: "Evidence.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    size: 0,
  };
  expect(
    await extractAttachmentText(metadata, await docx("Verified Word evidence")),
  ).toMatchObject({ format: "docx", text: "Verified Word evidence\n\n" });
  const zip = new JSZip();
  zip.file("word/document.xml", "x".repeat(51 * 1024 * 1024));
  await expect(
    extractAttachmentText(
      metadata,
      await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
    ),
  ).rejects.toThrow("exceeds extraction budget");
  const missing = new JSZip();
  missing.file("other.xml", "nothing");
  await expect(
    extractAttachmentText(
      metadata,
      await missing.generateAsync({ type: "nodebuffer" }),
    ),
  ).rejects.toThrow("document body is missing");
});

test("text extraction reports truncation, decodes BOM text and rejects binary or unsupported files", async () => {
  const metadata = {
    id: "text",
    name: "Evidence.txt",
    mimeType: "text/plain",
    size: 0,
  };
  const large = await extractAttachmentText(
    metadata,
    Buffer.from("x".repeat(MAX_EXTRACTED_CHARS + 1)),
  );
  expect(large.truncated).toBe(true);
  expect(large.text.length).toBe(MAX_EXTRACTED_CHARS);
  expect(
    (
      await extractAttachmentText(
        metadata,
        Buffer.concat([
          Buffer.from([0xff, 0xfe]),
          Buffer.from("Evidence", "utf16le"),
        ]),
      )
    ).text,
  ).toBe("Evidence");
  await expect(
    extractAttachmentText(metadata, Buffer.from([0xff, 0x00])),
  ).rejects.toThrow();
  await expect(
    extractAttachmentText(
      { ...metadata, mimeType: "image/png" },
      Buffer.from("image"),
    ),
  ).rejects.toThrow("visual recognition");
});

test("paged reads preserve Unicode boundaries and extraction cache cannot be mutated by callers", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-extracted-unicode-"));
  try {
    const service = new AttachmentService(root);
    const text = "x".repeat(15999) + String.fromCodePoint(0x1f600) + "tail";
    const attachment = await service.upload("Evidence.txt", Buffer.from(text));
    const result = await service.extract(attachment.id);
    Object.assign(result, { text: "tampered" });
    expect((await service.extract(attachment.id)).text).toBe(text);
    const first = (await service.read(attachment.id)) as any;
    expect(first.nextOffset).toBe(15999);
    const second = (await service.read(attachment.id, first.nextOffset)) as any;
    expect(first.content + second.content).toBe(text);
    await expect(service.read(attachment.id, 16000)).rejects.toThrow(
      "splits a Unicode character",
    );
    await service.remove([attachment.id]);
    await expect(service.extract(attachment.id)).rejects.toThrow("unavailable");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
