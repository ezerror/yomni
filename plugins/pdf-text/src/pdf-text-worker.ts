import { Worker } from "node:worker_threads";
import type { PdfTextRequest, PdfTextResult } from "@yomni/contracts";

export type PdfWorkerReply =
  | { readonly ok: true; readonly result: PdfTextResult }
  | { readonly ok: false; readonly error: string };

export class PdfTextWorker {
  private readonly active = new Map<Worker, (reason: unknown) => void>();
  private readonly terminating = new Set<Promise<number>>();
  private closed = false;

  constructor(private readonly workerPath: string) {}

  async extract(
    request: PdfTextRequest,
    signal: AbortSignal,
  ): Promise<PdfTextResult> {
    signal.throwIfAborted();
    if (this.closed) throw new Error("PDF text extractor is closed");
    const bytes = new Uint8Array(request.bytes);
    const worker = new Worker(this.workerPath, {
      workerData: { ...request, bytes },
      transferList: [bytes.buffer],
      ...(request.maxHeapMb === undefined
        ? {}
        : { resourceLimits: { maxOldGenerationSizeMb: request.maxHeapMb } }),
      execArgv: [],
      env: {},
    });
    return new Promise((resolve, reject) => {
      const finish = (settle: () => void) => {
        if (!this.active.delete(worker)) return;
        signal.removeEventListener("abort", abort);
        const terminating = worker.terminate();
        this.terminating.add(terminating);
        void terminating
          .finally(() => this.terminating.delete(terminating))
          .catch(() => {});
        settle();
      };
      const fail = (reason: unknown) => finish(() => reject(reason));
      const abort = () => fail(signal.reason);
      this.active.set(worker, fail);
      worker.once("error", fail);
      worker.once("exit", (code) => {
        fail(new Error(`PDF text extractor exited without a result (${code})`));
      });
      worker.once("message", (reply: PdfWorkerReply) => {
        if (reply.ok) finish(() => resolve(reply.result));
        else fail(new Error(reply.error));
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const reason = new DOMException("PDF text extractor closed", "AbortError");
    for (const fail of this.active.values()) fail(reason);
    await Promise.allSettled(this.terminating);
  }
}
