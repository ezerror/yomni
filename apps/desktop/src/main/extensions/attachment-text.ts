import { createHash } from "node:crypto";
import { fromBuffer } from "yauzl";
import type { Attachment, AttachmentExtraction } from "@anypal/contracts";

export const MAX_EXTRACTED_CHARS = 1_000_000;
const MAX_PDF_PAGES = 500;
const MAX_DOCX_EXPANDED_BYTES = 50 * 1024 * 1024;
export const attachmentTextRevision = (bytes: Buffer): string =>
  createHash("sha256")
    .update("attachment-text-v1\0")
    .update(bytes)
    .digest("hex");

async function validateDocxArchive(bytes: Buffer): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    fromBuffer(
      bytes,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (error, zip) => {
        if (error || !zip) {
          reject(error ?? new Error("Invalid DOCX archive"));
          return;
        }
        let total = 0,
          count = 0,
          document = false;
        const fail = (cause: Error) => {
          zip.close();
          reject(cause);
        };
        zip.on("error", fail);
        zip.on("entry", (entry) => {
          total += entry.uncompressedSize;
          if (
            ++count > 10000 ||
            total > MAX_DOCX_EXPANDED_BYTES ||
            entry.generalPurposeBitFlag & 1
          ) {
            fail(
              new Error(
                "DOCX archive exceeds extraction budget or is encrypted",
              ),
            );
            return;
          }
          document ||= entry.fileName === "word/document.xml";
          zip.readEntry();
        });
        zip.on("end", () => {
          zip.close();
          if (!document) reject(new Error("DOCX document body is missing"));
          else resolve();
        });
        zip.readEntry();
      },
    ),
  );
}

export async function extractAttachmentText(
  metadata: Attachment,
  bytes: Buffer,
): Promise<AttachmentExtraction> {
  let text: string,
    format: AttachmentExtraction["format"],
    pages: number | undefined;
  const warnings: string[] = [];
  if (
    [
      "text/plain",
      "text/markdown",
      "text/csv",
      "text/tab-separated-values",
      "application/json",
    ].includes(metadata.mimeType)
  ) {
    const encoding =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? "utf-16le"
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? "utf-16be"
          : "utf-8";
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (text.includes("\0")) throw new Error("Attachment is not readable text");
    format = "text";
  } else if (metadata.mimeType === "application/pdf") {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = getDocument({
      data: new Uint8Array(bytes),
      useWorkerFetch: false,
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    });
    try {
      const document = await task.promise;
      pages = document.numPages;
      if (pages > MAX_PDF_PAGES)
        throw new Error("PDF exceeds 500-page extraction budget");
      const parts: string[] = [];
      let length = 0;
      for (let number = 1; number <= pages; number++) {
        const page = await document.getPage(number);
        try {
          const content = await page.getTextContent();
          const body = content.items
            .map((item) =>
              "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "",
            )
            .join("")
            .trim();
          const part = `[Page ${number}]\n${body}`;
          parts.push(part);
          length += part.length + 2;
          if (length > MAX_EXTRACTED_CHARS) break;
        } finally {
          page.cleanup();
        }
      }
      text = parts.join("\n\n");
      if (!parts.some((part) => part.replace(/^\[Page \d+\]\s*/, "").trim()))
        throw new Error(
          "PDF has no extractable text; OCR or visual recognition is required",
        );
      format = "pdf";
    } finally {
      await task.destroy();
    }
  } else if (
    metadata.mimeType ===
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    await validateDocxArchive(bytes);
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({ buffer: bytes });
    text = result.value;
    warnings.push(
      ...result.messages
        .slice(0, 20)
        .map((message) => message.message.slice(0, 500)),
    );
    format = "docx";
  } else
    throw new Error(
      metadata.mimeType.startsWith("image/")
        ? "Images require visual recognition; inspect the image included in the message."
        : "This attachment format cannot be read as text. Use PDF, Word, Excel, PowerPoint or a supported audio file.",
    );
  const truncated = text.length > MAX_EXTRACTED_CHARS;
  return {
    attachment: metadata,
    revision: attachmentTextRevision(bytes),
    text: text.slice(0, MAX_EXTRACTED_CHARS),
    format,
    truncated,
    ...(pages !== undefined ? { pages } : {}),
    warnings,
  };
}
