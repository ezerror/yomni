import { join } from "node:path";
import {
  PDF_TEXT_CONTRACT,
  type PdfTextRequest,
  type PluginModule,
} from "@yomni/contracts";
import { PdfTextWorker } from "./pdf-text-worker";

function isLimit(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
  );
}

function parseRequest(value: unknown): PdfTextRequest {
  if (value && typeof value === "object") {
    const { bytes, layout, maxPages, maxCharacters, maxHeapMb } =
      value as Partial<PdfTextRequest>;
    if (
      bytes instanceof Uint8Array &&
      (layout === "flow" || layout === "lines") &&
      isLimit(maxPages) &&
      isLimit(maxCharacters) &&
      isLimit(maxHeapMb)
    )
      return {
        bytes,
        layout,
        ...(maxPages === undefined ? {} : { maxPages }),
        ...(maxCharacters === undefined ? {} : { maxCharacters }),
        ...(maxHeapMb === undefined ? {} : { maxHeapMb }),
      };
  }
  throw new TypeError("Invalid PDF text extraction request");
}

export const activate: PluginModule["activate"] = async (host) => {
  const worker = new PdfTextWorker(join(__dirname, "extract-pdf.worker.cjs"));
  host.lifetime.defer(() => worker.close());
  return {
    services: {
      "yomni.pdf-text.parser": {
        ...PDF_TEXT_CONTRACT,
        methods: {
          extract: {
            requiredPermissions: ["yomni.fs.read"],
            timeoutMs: 300_000,
            call(input, context) {
              const signal = AbortSignal.any([context.signal, host.signal]);
              signal.throwIfAborted();
              return worker.extract(parseRequest(input), signal);
            },
          },
        },
      },
    },
  };
};
