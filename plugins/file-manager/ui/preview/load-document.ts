import * as XLSX from "xlsx";
import { strFromU8, unzipSync } from "fflate";

export const DOCUMENT_LIMIT = 40 * 1024 * 1024;
export type DocumentKind = "pdf" | "document" | "spreadsheet" | "presentation";
export type TextDocument = { kind: "text"; pages: string[] };
export type SpreadsheetDocument = {
  kind: "sheets";
  sheets: { name: string; rows: string[][]; truncated: boolean }[];
};

export async function fetchDocument(
  source: string,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(source, { signal });
  if (!response.ok) throw new Error("无法读取文件，请重新打开后重试。");
  if (Number(response.headers.get("content-length")) > DOCUMENT_LIMIT) {
    await response.body?.cancel();
    throw new Error("文档超过 40 MiB，请使用外部应用打开。");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("无法读取文件内容。");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > DOCUMENT_LIMIT)
        throw new Error("文档超过 40 MiB，请使用外部应用打开。");
      chunks.push(item.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  signal.throwIfAborted();
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result.buffer;
}

export function inspectArchive(
  data: Uint8Array,
  select: (name: string) => boolean = () => false,
) {
  let size = 0;
  let count = 0;
  return unzipSync(data, {
    filter(entry) {
      size += entry.originalSize;
      count += 1;
      if (size > 64 * 1024 * 1024 || count > 12000)
        throw new Error("文档解压内容过大，请使用外部应用打开。");
      return select(entry.name);
    },
  });
}

export async function parseDocument(
  kind: Exclude<DocumentKind, "pdf">,
  data: ArrayBuffer,
  name: string,
  mammoth?: typeof import("mammoth"),
): Promise<TextDocument | SpreadsheetDocument> {
  const bytes = new Uint8Array(data);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) inspectArchive(bytes);
  if (kind === "document") {
    if (!mammoth) throw new Error("Missing document reader");
    const result = await mammoth.extractRawText({ arrayBuffer: data });
    return { kind: "text", pages: [result.value] };
  }
  if (kind === "presentation") {
    const files = inspectArchive(bytes, (path) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(path),
    );
    const paths = Object.keys(files).sort(
      (a, b) =>
        Number(a.match(/slide(\d+)\.xml$/)?.[1]) -
        Number(b.match(/slide(\d+)\.xml$/)?.[1]),
    );
    if (!paths.length) throw new Error("未找到可预览的幻灯片。");
    const pages = paths.map((path) => {
      const xml = new DOMParser().parseFromString(
        strFromU8(files[path]),
        "application/xml",
      );
      if (xml.querySelector("parsererror"))
        throw new Error("幻灯片内容已损坏，无法预览。");
      return Array.from(
        xml.getElementsByTagNameNS(
          "http://schemas.openxmlformats.org/drawingml/2006/main",
          "p",
        ),
      )
        .map((paragraph) =>
          Array.from(
            paragraph.getElementsByTagNameNS(
              "http://schemas.openxmlformats.org/drawingml/2006/main",
              "t",
            ),
          )
            .map((node) => node.textContent ?? "")
            .join(""),
        )
        .join("\n");
    });
    return { kind: "text", pages };
  }
  const plainText = /\.(csv|tsv)$/i.test(name);
  const workbook = XLSX.read(
    plainText ? new TextDecoder().decode(bytes) : bytes,
    {
      type: plainText ? "string" : "array",
      sheetRows: 10001,
      cellHTML: false,
      cellFormula: false,
      cellStyles: false,
      bookVBA: false,
      ...(name.toLowerCase().endsWith(".tsv") ? { FS: "\t" } : {}),
    },
  );
  const sheets = workbook.SheetNames.slice(0, 100).map((sheetName) => {
    const sheet = workbook.Sheets[sheetName];
    const range = XLSX.utils.decode_range(sheet["!ref"] || "A1");
    const fullRange = XLSX.utils.decode_range(
      sheet["!fullref"] || sheet["!ref"] || "A1",
    );
    const endRow = Math.min(range.e.r, range.s.r + 9999);
    const endColumn = Math.min(range.e.c, range.s.c + 255);
    const rows: string[][] = [];
    for (let row = range.s.r; row <= endRow; row++) {
      const cells: string[] = [];
      for (let column = range.s.c; column <= endColumn; column++) {
        const cell = sheet[XLSX.utils.encode_cell({ r: row, c: column })];
        cells.push(cell ? XLSX.utils.format_cell(cell) : "");
      }
      rows.push(cells);
    }
    return {
      name: sheetName,
      rows,
      truncated: fullRange.e.r > endRow || fullRange.e.c > endColumn,
    };
  });
  return { kind: "sheets", sheets };
}
