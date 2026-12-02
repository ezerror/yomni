import type { ResourceContentClient } from "@yomni/plugin-sdk/resource-content";
import { extname } from "@yomni/plugin-sdk/workspace-path";
import { createHash } from "node:crypto";
import {
  extractMedia,
  PdfTextUnavailableError,
  type PdfTextExtractor,
} from "./media-extractor";

export interface DocumentAttachmentInput {
  attachmentId: string;
  name: string;
  mimeType: string;
}

const formats: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel.sheet.binary.macroenabled.12": "xlsb",
  "application/vnd.ms-excel.sheet.macroenabled.12": "xlsm",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
};
const extensions = new Set(Object.values(formats));

interface ExtractedDocument {
  text: string;
  format: string;
  truncated: boolean;
  warnings: string[];
}

export class DocumentAttachmentExtractor {
  private readonly cache = new Map<string, ExtractedDocument>();

  constructor(private readonly extract = extractMedia) {}

  clear(): void {
    this.cache.clear();
  }

  /** Consume the public attachment resource, never a host cache filename or workspace path. */
  async read(
    input: DocumentAttachmentInput,
    resources: Pick<ResourceContentClient, "read">,
    signal: AbortSignal,
    resourcePath: string,
    extractPdfText?: PdfTextExtractor,
  ) {
    signal.throwIfAborted();
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        input.attachmentId,
      )
    )
      throw new Error("Choose a document attached to this conversation");
    const mime = input.mimeType.toLowerCase().split(";")[0].trim();
    const extension =
      formats[mime] ??
      ([
        "",
        "application/octet-stream",
        "application/zip",
        "application/x-cfb",
        "application/x-ole-storage",
      ].includes(mime)
        ? extname(input.name).slice(1).toLowerCase()
        : "");
    if (!extensions.has(extension))
      throw new Error(
        "This document format is not supported. Export it as PDF, DOCX, XLSX or PPTX and attach the exported file",
      );
    const resource = await resources.read(`attachment:${input.attachmentId}`);
    signal.throwIfAborted();
    if (!resource || !(resource.bytes instanceof Uint8Array))
      throw new Error("The document is unavailable. Attach the file again");
    const bytes = Buffer.from(resource.bytes);
    if (!bytes.length || bytes.length > 25 * 1024 * 1024)
      throw new Error("Attach a non-empty document of at most 25 MiB");
    const key = createHash("sha256")
      .update(`attachment-document-v1:${extension}\0`)
      .update(bytes)
      .digest("hex");
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return structuredClone(cached);
    }
    let result: Record<string, any>;
    try {
      result = await this.extract(
        bytes,
        extension,
        signal,
        resourcePath,
        extractPdfText,
      );
    } catch (cause) {
      signal.throwIfAborted();
      if (cause instanceof PdfTextUnavailableError) throw cause;
      throw new Error(
        "The document could not be read. Check that it opens normally, then export it as PDF, DOCX, XLSX or PPTX and attach it again",
        { cause },
      );
    }
    signal.throwIfAborted();
    if (
      typeof result.text !== "string" ||
      result.text.length > 1_000_000 ||
      typeof result.truncated !== "boolean" ||
      !Array.isArray(result.warnings) ||
      !result.warnings.every((warning: unknown) => typeof warning === "string")
    )
      throw new Error(
        "The document could not be read. Export it to a supported format and attach it again",
      );
    if (!result.text.trim())
      throw new Error(
        "This document contains no extractable text. Export a copy with selectable text or use OCR, then attach it again",
      );
    const extracted = {
      text: result.text,
      format: extension,
      truncated: result.truncated,
      warnings: result.warnings as string[],
    };
    this.cache.set(key, extracted);
    while (this.cache.size > 4)
      this.cache.delete(this.cache.keys().next().value!);
    return structuredClone(extracted);
  }
}
