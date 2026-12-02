import { Worker } from "node:worker_threads";
import type { PdfTextRequest, PdfTextResult } from "@yomni/contracts";
import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import { join } from "@yomni/plugin-sdk/workspace-path";

const extractionTimeout = 30_000;
const extractionTimeoutMessage =
  "Document extraction exceeded 30 seconds; try a smaller document";

export type PdfTextExtractor = (
  bytes: Uint8Array,
  signal: AbortSignal,
) => Promise<PdfTextResult>;

export class PdfTextUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super(
      "PDF text extraction is unavailable. Enable a PDF text provider and try again",
      options,
    );
  }
}

export function pdfTextExtractor(
  host: {
    readonly services?: Readonly<Record<string, Pick<ServiceHandle, "call">>>;
  },
  { projectId, sessionId }: Pick<ServiceCallScope, "projectId" | "sessionId">,
): PdfTextExtractor {
  return async (bytes, signal) => {
    signal.throwIfAborted();
    const service = host.services?.pdfText;
    if (!service) throw new PdfTextUnavailableError();
    const request = {
      bytes,
      layout: "lines",
      maxPages: 500,
      maxCharacters: 1_000_000,
      maxHeapMb: 256,
    } satisfies PdfTextRequest;
    try {
      const result = (await service.call("extract", request, {
        ...(projectId ? { projectId } : {}),
        ...(sessionId ? { sessionId } : {}),
        signal,
        timeoutMs: extractionTimeout,
      })) as Partial<PdfTextResult> | undefined;
      signal.throwIfAborted();
      if (
        typeof result?.text !== "string" ||
        result.text.length > request.maxCharacters ||
        typeof result.pages !== "number" ||
        !Number.isSafeInteger(result.pages) ||
        result.pages < 1 ||
        result.pages > request.maxPages ||
        typeof result.truncated !== "boolean"
      )
        throw new Error("The PDF text provider returned an invalid result");
      return {
        text: result.text,
        pages: result.pages,
        truncated: result.truncated,
      };
    } catch (cause) {
      signal.throwIfAborted();
      if (cause instanceof Error && "code" in cause) {
        if (cause.code === "TIMEOUT")
          throw new Error(extractionTimeoutMessage, { cause });
        if (cause.code === "UNAVAILABLE")
          throw new PdfTextUnavailableError({ cause });
      }
      throw cause;
    }
  };
}

/** Shared by workspace reads and attachment providers; all document parsing stays off the main thread. */
export async function extractMedia(
  bytes: Uint8Array,
  extension: string,
  signal: AbortSignal,
  resourcePath: string,
  extractPdfText?: PdfTextExtractor,
): Promise<Record<string, any>> {
  signal.throwIfAborted();
  if (extension === "pdf") {
    if (!extractPdfText) throw new PdfTextUnavailableError();
    const { text, truncated } = await extractPdfText(bytes, signal);
    return { text, truncated, format: extension, warnings: [] };
  }
  const worker = new Worker(join(resourcePath, "dist/media.worker.cjs"), {
    workerData: { resourcePath },
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, value?: Record<string, any>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      void worker.terminate();
      error ? reject(error) : resolve(value!);
    };
    const abort = () =>
      finish(new DOMException("Document extraction cancelled", "AbortError"));
    const timer = setTimeout(
      () => finish(new Error(extractionTimeoutMessage)),
      extractionTimeout,
    );
    signal.addEventListener("abort", abort, { once: true });
    worker.once("error", (error) => finish(error));
    worker.once("exit", (code) => {
      if (!settled) finish(new Error(`Media extractor exited (${code})`));
    });
    worker.once("message", (message) =>
      finish(
        message.error ? new Error(message.error) : undefined,
        message.value,
      ),
    );
    if (signal.aborted) abort();
    else worker.postMessage({ bytes, extension });
  });
}
