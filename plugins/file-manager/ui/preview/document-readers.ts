import type { PluginHostWorkbenchApi } from "@yomni/contracts";

export type ReaderHost = Pick<PluginHostWorkbenchApi, "readAsset">;
interface Modules {
  "pdf-reader.js": Pick<
    typeof import("pdfjs-dist/legacy/build/pdf.mjs"),
    "getDocument" | "PDFWorker"
  >;
  "word-reader.js": { default: typeof import("mammoth") };
}

function lazy<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () =>
    (pending ??= load().catch((error) => {
      pending = undefined;
      throw error;
    }));
}

// The reader is selected by the plugin. Only the panel's own packaged assets
// are executable. A workspace file is always passed to the reader as data.
export function documentReaders(api: ReaderHost) {
  async function script(path: keyof Modules | "pdf.worker.js") {
    const { bytes, mime } = await api.readAsset(path);
    if (mime !== "text/javascript") throw new Error("Invalid document reader");
    return new Blob([bytes as BlobPart], { type: mime });
  }
  async function load<Name extends keyof Modules>(
    name: Name,
  ): Promise<Modules[Name]> {
    const url = URL.createObjectURL(await script(name));
    try {
      return await import(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return {
    pdf: lazy(async () => {
      const [reader, worker] = await Promise.all([
        load("pdf-reader.js"),
        script("pdf.worker.js"),
      ]);
      return { reader, worker };
    }),
    word: lazy(async () => (await load("word-reader.js")).default),
  };
}

export type DocumentReaders = ReturnType<typeof documentReaders>;
