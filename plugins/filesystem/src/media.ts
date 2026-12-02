import { open } from "./files";
import { extname } from "@yomni/plugin-sdk/workspace-path";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { readOptions } from "./read-options";
import { extractMedia, type PdfTextExtractor } from "./media-extractor";

export const mediaExtensions = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "pdf",
  "docx",
  "doc",
  "pptx",
  "ppt",
  "xlsx",
  "xls",
  "xlsb",
  "xlsm",
  "ods",
]);
export const extensionOf = (path: string) =>
  extname(path).slice(1).toLowerCase();
export async function readMedia(
  target: string,
  input: {
    path: string;
    startLine?: number;
    endLine?: number;
    maxLines?: number;
    version?: string;
  },
  context: ToolContext,
  resourcePath: string,
  extractPdfText?: PdfTextExtractor,
) {
  input = readOptions(input);
  const file = await open(target, "r");
  let bytes: Buffer, version: string;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 32 * 1024 * 1024)
      throw new Error("Media must be a regular file at most 32 MiB");
    version = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    if (input.version && input.version !== version)
      throw new Error("File changed between pages; restart reading");
    bytes = Buffer.alloc(info.size);
    let count = 0;
    while (count < bytes.length) {
      context.signal.throwIfAborted();
      const part = await file.read(bytes, count, bytes.length - count, count);
      if (!part.bytesRead) break;
      count += part.bytesRead;
    }
    const latest = await file.stat();
    if (
      count !== info.size ||
      `${latest.dev}:${latest.ino}:${latest.size}:${latest.mtimeMs}:${latest.ctimeMs}` !==
        version
    )
      throw new Error("File changed while reading");
  } finally {
    await file.close();
  }
  context.signal.throwIfAborted();
  const result = await extractMedia(
    bytes,
    extensionOf(target),
    context.signal,
    resourcePath,
    extractPdfText,
  );
  if (result.type === "image") return { ...result, path: input.path, version };
  // A single Office paragraph can be larger than the response budget; keep it readable in pages.
  const lines = (result.text as string).split(/\r?\n/).flatMap((line) => {
    if (line.length <= 2000) return [line];
    const chunks: string[] = [];
    let chunk = "";
    for (const character of line) {
      if (chunk.length + character.length > 2000) {
        chunks.push(chunk);
        chunk = "";
      }
      chunk += character;
    }
    if (chunk) chunks.push(chunk);
    return chunks;
  });
  const start = input.startLine ?? 1,
    max = input.maxLines ?? 100;
  const selected: string[] = [];
  let length = 0;
  for (let i = start - 1; i < Math.min(lines.length, start - 1 + max); i++) {
    const line = `${i + 1}: ${lines[i]}`;
    if (length + line.length > 12000) {
      if (!selected.length)
        throw new Error("Extracted line exceeds output budget");
      break;
    }
    selected.push(line);
    length += line.length + 1;
  }
  const { text: _text, ...metadata } = result;
  const nextLine = start + selected.length,
    hasMore = nextLine <= lines.length;
  return {
    ...metadata,
    type: "document",
    path: input.path,
    version,
    totalLines: lines.length,
    content: selected.join("\n"),
    hasMore,
    ...(hasMore ? { nextLine } : {}),
  };
}
