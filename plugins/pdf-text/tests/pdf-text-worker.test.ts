import { resolve } from "node:path";
import { expect, test } from "vitest";
import { PdfTextWorker } from "../src/pdf-text-worker";

function pdf(...pages: string[]): Buffer {
  const pageReferences = pages.map((_, index) => `${4 + index * 2} 0 R`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageReferences.join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const text of pages) {
    const pageNumber = objects.length + 1;
    const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageNumber + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    );
  }
  let body = "%PDF-1.4\n";
  const entries = ["0000000000 65535 f "];
  for (const [index, object] of objects.entries()) {
    entries.push(
      `${String(Buffer.byteLength(body)).padStart(10, "0")} 00000 n `,
    );
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${entries.length}\n${entries.join("\n")}\n`;
  body += `trailer\n<< /Size ${entries.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body);
}

const builtWorker = resolve("dist", "extract-pdf.worker.cjs");

test("packaged worker preserves the two PDF layouts and caller-owned bytes", async () => {
  const worker = new PdfTextWorker(builtWorker);
  const bytes = pdf("First page", "Second page");
  const original = Buffer.from(bytes);
  const { signal } = new AbortController();
  try {
    expect(await worker.extract({ bytes, layout: "flow" }, signal)).toEqual({
      text: "[Page 1]\nFirst page\n\n[Page 2]\nSecond page",
      pages: 2,
      truncated: false,
    });
    expect(await worker.extract({ bytes, layout: "lines" }, signal)).toEqual({
      text: "[Page 1]\nFirst page\n[Page 2]\nSecond page\n",
      pages: 2,
      truncated: false,
    });
    expect(bytes).toEqual(original);
  } finally {
    await worker.close();
  }
});

test("page budgets, truncation, and OCR guidance stay specific to the caller's layout", async () => {
  const worker = new PdfTextWorker(builtWorker);
  const bytes = pdf("First page", "Second page");
  const { signal } = new AbortController();
  try {
    await expect(
      worker.extract({ bytes, layout: "lines", maxPages: 1 }, signal),
    ).rejects.toThrow("PDF exceeds 1 page budget");
    expect(
      await worker.extract(
        { bytes, layout: "lines", maxCharacters: 12 },
        signal,
      ),
    ).toEqual({ text: "[Page 1]\nFir", pages: 2, truncated: true });
    await expect(
      worker.extract({ bytes: pdf(""), layout: "flow" }, signal),
    ).rejects.toThrow(
      "PDF has no extractable text; OCR or visual recognition is required",
    );
    await expect(
      worker.extract({ bytes: pdf(""), layout: "lines" }, signal),
    ).rejects.toThrow("PDF has no extractable text; OCR is required");
  } finally {
    await worker.close();
  }
});

test("cancelling one request leaves the other worker available and close waits for active work", async () => {
  const worker = new PdfTextWorker(builtWorker);
  const bytes = pdf("First page");
  const abort = new AbortController();
  const { signal } = new AbortController();
  try {
    const cancelled = expect(
      worker.extract({ bytes, layout: "flow" }, abort.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    const kept = worker.extract({ bytes, layout: "flow" }, signal);
    abort.abort();
    await cancelled;
    expect(await kept).toMatchObject({ text: "[Page 1]\nFirst page" });

    const closed = expect(
      worker.extract({ bytes, layout: "flow" }, signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    await worker.close();
    await closed;
    await expect(
      worker.extract({ bytes, layout: "flow" }, signal),
    ).rejects.toThrow("PDF text extractor is closed");
  } finally {
    await worker.close();
  }
});
