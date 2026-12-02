import { parentPort, workerData } from "node:worker_threads";
import type { PdfTextRequest, PdfTextResult } from "@yomni/contracts";
import type { TextContent } from "pdfjs-dist/types/src/display/api";
import type { PdfWorkerReply } from "./pdf-text-worker";

function flowText(items: TextContent["items"]): string {
  return items
    .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""))
    .join("")
    .trim();
}

function lineText(items: TextContent["items"]): string {
  let text = "";
  let previousY: number | undefined;
  for (const item of items) {
    if (!("str" in item) || !item.str) continue;
    const y = item.transform[5];
    if (
      previousY !== undefined &&
      typeof y === "number" &&
      Math.abs(y - previousY) > 2 &&
      text &&
      !text.endsWith("\n")
    )
      text += "\n";
    text += item.str + (item.hasEOL ? "\n" : " ");
    if (typeof y === "number") previousY = y;
  }
  return text.trimEnd();
}

async function extractPdfText(request: PdfTextRequest): Promise<PdfTextResult> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: request.bytes,
    useWorkerFetch: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  try {
    const document = await task.promise;
    const pages = document.numPages;
    if (request.maxPages !== undefined && pages > request.maxPages)
      throw new Error(`PDF exceeds ${request.maxPages} page budget`);
    const lines = request.layout === "lines";
    const separator = lines ? "" : "\n\n";
    const maxCharacters = request.maxCharacters ?? Infinity;
    const parts: string[] = [];
    let length = 0;
    for (let number = 1; number <= pages && length <= maxCharacters; number++) {
      const page = await document.getPage(number);
      try {
        const { items } = await page.getTextContent();
        const body = lines ? lineText(items) : flowText(items);
        const part = `[Page ${number}]\n${body}${lines ? "\n" : ""}`;
        length += part.length + (parts.length ? separator.length : 0);
        parts.push(part);
      } finally {
        page.cleanup();
      }
    }
    const text = parts.join(separator);
    const hasText = lines
      ? text.replace(/\[Page \d+\]/g, "").trim()
      : parts.some((part) => part.replace(/^\[Page \d+\]\s*/, "").trim());
    if (!hasText)
      throw new Error(
        lines
          ? "PDF has no extractable text; OCR is required"
          : "PDF has no extractable text; OCR or visual recognition is required",
      );
    return {
      text: text.slice(0, maxCharacters),
      pages,
      truncated: text.length > maxCharacters,
    };
  } finally {
    await task.destroy();
  }
}

const reply = (message: PdfWorkerReply) => parentPort!.postMessage(message);
void extractPdfText(workerData as PdfTextRequest).then(
  (result) => reply({ ok: true, result }),
  (error: unknown) =>
    reply({
      ok: false,
      error: String(error instanceof Error ? error.message : error).slice(
        0,
        1000,
      ),
    }),
);
