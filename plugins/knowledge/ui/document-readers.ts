import type { WorkbenchApi } from "./host-api.ts";

interface Assets {
  "word-reader.js": { default: typeof import("mammoth") };
  "sheet-reader.js": Pick<typeof import("xlsx"), "read" | "utils">;
  "pdf-reader.js": Pick<
    typeof import("pdfjs-dist/legacy/build/pdf.mjs"),
    "getDocument"
  >;
  "pdf.worker.js": unknown;
}

// Only package assets requested through the active workbench may provide code.
// User files are passed as data to the selected reader.
async function loadAsset<K extends keyof Assets>(
  api: WorkbenchApi,
  path: K,
): Promise<Assets[K]> {
  const { bytes, mime } = await api.readAsset(path);
  if (mime !== "text/javascript") throw new Error("Invalid document reader");
  const url = URL.createObjectURL(
    new Blob([bytes as BlobPart], { type: mime }),
  );
  try {
    return await import(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function lazy<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () =>
    (pending ??= load().catch((error) => {
      pending = undefined;
      throw error;
    }));
}

export function documentReaders(api: WorkbenchApi) {
  return {
    word: lazy(async () => (await loadAsset(api, "word-reader.js")).default),
    sheet: lazy(() => loadAsset(api, "sheet-reader.js")),
    pdf: lazy(async () => {
      const [reader, worker] = await Promise.all([
        loadAsset(api, "pdf-reader.js"),
        loadAsset(api, "pdf.worker.js"),
      ]);
      (
        globalThis as typeof globalThis & { pdfjsWorker?: unknown }
      ).pdfjsWorker = worker;
      return reader;
    }),
  };
}

export type DocumentReaders = ReturnType<typeof documentReaders>;
