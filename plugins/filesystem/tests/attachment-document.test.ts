import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import JSZip from "jszip";
import { DocumentAttachmentExtractor } from "../src/attachment-document";
import { pdfTextExtractor } from "../src/media-extractor";

const documents = new DocumentAttachmentExtractor();
const extractAttachmentDocument = documents.read.bind(documents);

const resourcePath = fileURLToPath(new URL("../", import.meta.url));
const attachmentId = "00000000-0000-0000-0000-000000000001";
const signal = () => new AbortController().signal;
const resource = (bytes: Buffer) => ({
  read: vi.fn(async () => ({
    bytes: Uint8Array.from(bytes),
    mimeType: "application/octet-stream",
  })),
});

it("passes authorized PDF attachments to the scoped service and can retry after it becomes available", async () => {
  const extractor = new DocumentAttachmentExtractor();
  const bytes = Buffer.from("%PDF-1.4 attachment bytes");
  const commands = resource(bytes);
  const input = {
    attachmentId,
    name: "sample.pdf",
    mimeType: "application/pdf",
  };
  const callSignal = signal();
  const call = vi.fn(async () => ({
    text: "[Page 1]\nAttachment PDF\n",
    pages: 1,
    truncated: false,
  }));
  const host = { services: {} as { pdfText?: { call: typeof call } } };
  const extractPdfText = pdfTextExtractor(host, {
    projectId: "p",
    sessionId: "s",
  });
  const read = () =>
    extractor.read(input, commands, callSignal, resourcePath, extractPdfText);
  await expect(read()).rejects.toThrow("Enable a PDF text provider");
  host.services.pdfText = { call };
  await expect(read()).resolves.toEqual({
    text: "[Page 1]\nAttachment PDF\n",
    format: "pdf",
    truncated: false,
    warnings: [],
  });
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "extract",
    {
      bytes,
      layout: "lines",
      maxPages: 500,
      maxCharacters: 1_000_000,
      maxHeapMb: 256,
    },
    { projectId: "p", sessionId: "s", signal: callSignal, timeoutMs: 30_000 },
  );
  expect(commands.read).toHaveBeenCalledTimes(2);
});

it("reads a renamed spreadsheet from the authorized attachment resource, preserving multiple sheets", async () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ["Name", "Amount"],
      ["First", 42],
    ]),
    "Revenue",
  );
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ["Name", "Amount"],
      ["Second", 7],
    ]),
    "Costs",
  );
  const commands = resource(
    XLSX.write(book, { type: "buffer", bookType: "xlsx" }),
  );
  const result = await extractAttachmentDocument(
    {
      attachmentId,
      name: "upload.bin",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
    commands,
    signal(),
    resourcePath,
  );
  expect(commands.read).toHaveBeenCalledExactlyOnceWith(
    `attachment:${attachmentId}`,
  );
  expect(result.format).toBe("xlsx");
  expect(result.text).toContain("[Sheet Revenue]\nName,Amount\nFirst,42");
  expect(result.text).toContain("[Sheet Costs]\nName,Amount\nSecond,7");
  expect(result.truncated).toBe(false);
  expect(result.warnings.join(" ")).toContain(
    "formulas/macros are not executed",
  );
}, 15_000);

it("uses the same worker parser to read DOCX attachments without relying on a local path", async () => {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Attachment evidence 中文</w:t></w:r></w:p></w:body></w:document>',
  );
  const result = await extractAttachmentDocument(
    {
      attachmentId,
      name: "word.docx",
      mimeType: "application/octet-stream",
    },
    resource(await zip.generateAsync({ type: "nodebuffer" })),
    signal(),
    resourcePath,
  );
  expect(result).toMatchObject({ format: "docx", truncated: false });
  expect(result.text).toContain("Attachment evidence 中文");
});

it("returns slideshow text in slide order and rejects damaged documents", async () => {
  const zip = new JSZip();
  zip.file(
    "ppt/slides/slide2.xml",
    '<p:sld xmlns:p="p" xmlns:a="a"><a:t>Second slide</a:t></p:sld>',
  );
  zip.file(
    "ppt/slides/slide1.xml",
    '<p:sld xmlns:p="p" xmlns:a="a"><a:t>First slide</a:t></p:sld>',
  );
  const input = {
    attachmentId,
    name: "slides.pptx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  const result = await extractAttachmentDocument(
    input,
    resource(await zip.generateAsync({ type: "nodebuffer" })),
    signal(),
    resourcePath,
  );
  expect(result.text).toBe("[Slide 1]\nFirst slide\n[Slide 2]\nSecond slide\n");
  await expect(
    extractAttachmentDocument(
      input,
      resource(Buffer.from("damaged document")),
      signal(),
      resourcePath,
    ),
  ).rejects.toThrow();
});

it("does not fetch unsupported attachments or continue after resource access is cancelled", async () => {
  const commands = resource(Buffer.from("unused"));
  await expect(
    extractAttachmentDocument(
      {
        attachmentId,
        name: "photo.xlsx",
        mimeType: "image/png",
      },
      commands,
      signal(),
      resourcePath,
    ),
  ).rejects.toThrow("format is not supported");
  expect(commands.read).not.toHaveBeenCalled();
  const abort = new AbortController();
  const cancelled = {
    read: vi.fn(async () => {
      abort.abort();
      return {
        bytes: Uint8Array.from(Buffer.from("unused")),
        mimeType: "application/octet-stream",
      };
    }),
  };
  await expect(
    extractAttachmentDocument(
      {
        attachmentId,
        name: "word.docx",
        mimeType: "application/octet-stream",
      },
      cancelled,
      abort.signal,
      resourcePath,
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it("cancels and terminates an active extraction worker", async () => {
  const zip = new JSZip();
  zip.file(
    "ppt/slides/slide1.xml",
    '<p:sld xmlns:p="p" xmlns:a="a"><a:t>Slide</a:t></p:sld>',
  );
  const abort = new AbortController();
  const pending = extractAttachmentDocument(
    {
      attachmentId,
      name: "slides.pptx",
      mimeType: "application/octet-stream",
    },
    resource(await zip.generateAsync({ type: "nodebuffer" })),
    abort.signal,
    resourcePath,
  );
  const timer = setTimeout(() => abort.abort(), 5);
  try {
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    clearTimeout(timer);
  }
});

it("caches only successful extraction and still reauthorizes each resource read", async () => {
  const parse = vi.fn(async () => ({
    text: "Original",
    truncated: false,
    warnings: [],
  }));
  const extractor = new DocumentAttachmentExtractor(parse);
  const commands = resource(Buffer.from("same document bytes"));
  const input = {
    attachmentId,
    name: "book.xlsx",
    mimeType: "application/octet-stream",
  };
  const first = await extractor.read(input, commands, signal(), resourcePath);
  first.text = "Changed externally";
  first.warnings.push("Changed externally");
  expect(
    await extractor.read(input, commands, signal(), resourcePath),
  ).toMatchObject({
    text: "Original",
    warnings: [],
  });
  expect(commands.read).toHaveBeenCalledTimes(2);
  expect(parse).toHaveBeenCalledTimes(1);
  const failed = vi
    .fn()
    .mockRejectedValueOnce(new Error("Temporary failure"))
    .mockResolvedValue({ text: "Recovered", truncated: false, warnings: [] });
  const retry = new DocumentAttachmentExtractor(failed);
  await expect(
    retry.read(input, commands, signal(), resourcePath),
  ).rejects.toThrow("The document could not be read");
  expect((await retry.read(input, commands, signal(), resourcePath)).text).toBe(
    "Recovered",
  );
  expect(failed).toHaveBeenCalledTimes(2);
});

it("does not report empty text as successful extraction", async () => {
  const parse = vi
    .fn()
    .mockResolvedValueOnce({ text: "\n  ", truncated: false, warnings: [] })
    .mockResolvedValue({
      text: "Recovered text",
      truncated: false,
      warnings: [],
    });
  const extractor = new DocumentAttachmentExtractor(parse);
  const input = {
    attachmentId,
    name: "word.docx",
    mimeType: "application/octet-stream",
  };
  const commands = resource(Buffer.from("same source"));
  await expect(
    extractor.read(input, commands, signal(), resourcePath),
  ).rejects.toThrow("no extractable text");
  expect(
    (await extractor.read(input, commands, signal(), resourcePath)).text,
  ).toBe("Recovered text");
  expect(parse).toHaveBeenCalledTimes(2);
});

it("does not cache a cancelled result and evicts older document content", async () => {
  const abort = new AbortController();
  const parse = vi.fn(async () => {
    if (parse.mock.calls.length === 1) abort.abort();
    return { text: "Evidence", truncated: false, warnings: [] };
  });
  const extractor = new DocumentAttachmentExtractor(parse);
  const input = {
    attachmentId,
    name: "book.xlsx",
    mimeType: "application/octet-stream",
  };
  const first = resource(Buffer.from("first"));
  await expect(
    extractor.read(input, first, abort.signal, resourcePath),
  ).rejects.toMatchObject({ name: "AbortError" });
  await extractor.read(input, first, signal(), resourcePath);
  expect(parse).toHaveBeenCalledTimes(2);
  for (let index = 0; index < 4; index++)
    await extractor.read(
      input,
      resource(Buffer.from(`other-${index}`)),
      signal(),
      resourcePath,
    );
  await extractor.read(input, first, signal(), resourcePath);
  expect(parse).toHaveBeenCalledTimes(7);
});
