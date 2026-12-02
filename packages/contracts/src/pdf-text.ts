/** Extracts text from PDF bytes already read under the caller's permissions. */
export const PDF_TEXT_CONTRACT = {
  contract: "yomni.pdf-text",
  apiVersion: 1,
  transport: "reference",
} as const;

export interface PdfTextRequest {
  readonly bytes: Uint8Array;
  readonly layout: "flow" | "lines";
  readonly maxPages?: number;
  readonly maxCharacters?: number;
  readonly maxHeapMb?: number;
}

export interface PdfTextResult {
  readonly text: string;
  readonly pages: number;
  readonly truncated: boolean;
}
