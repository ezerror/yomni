import { Worker } from "node:worker_threads";
import { join } from "@anypal/plugin-sdk/workspace-path";

/** Shared by workspace reads and attachment providers; all document parsing stays off the main thread. */
export async function extractMedia(
  bytes: Uint8Array,
  extension: string,
  signal: AbortSignal,
  resourcePath: string,
): Promise<Record<string, any>> {
  signal.throwIfAborted();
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
      () =>
        finish(
          new Error(
            "Document extraction exceeded 30 seconds; try a smaller document",
          ),
        ),
      30_000,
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
