import { Worker } from "node:worker_threads";
import { z } from "zod";
import type { Attachment, AttachmentExtraction } from "@yomni/contracts";
import { attachmentTextRevision } from "./attachment-text";
import { annotationSchema, codeReviewAnnotationSchema } from "./attachment-schema";

const resultSchema = z
  .object({
    attachment: z
      .object({
        id: z.string().min(1).max(200),
        name: z.string().min(1).max(255),
        mimeType: z.string().max(200),
        size: z.number().int().nonnegative(),
        previewText: z.string().max(120).optional(),
        browserAnnotation: annotationSchema.optional(),
        codeReviewAnnotation: codeReviewAnnotationSchema.optional(),
      })
      .strict(),
    revision: z.string().regex(/^[0-9a-f]{64}$/),
    text: z.string(),
    format: z.enum(["text", "pdf", "docx"]),
    truncated: z.boolean(),
    pages: z.number().int().positive().optional(),
    warnings: z.array(z.string()),
  })
  .strict();
const replySchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: resultSchema }).strict(),
  z.object({ ok: z.literal(false), error: z.string().max(1000) }).strict(),
]);

export class AttachmentTextClient {
  private readonly active = new Map<Worker, (error: Error) => void>();
  private readonly ending = new Set<Promise<number>>();
  private closed = false;
  constructor(
    private readonly workerPath: string,
    private readonly timeoutMs?: number,
  ) {}

  async extract(
    metadata: Attachment,
    bytes: Buffer,
    signal?: AbortSignal,
  ): Promise<AttachmentExtraction> {
    signal?.throwIfAborted();
    if (bytes.byteLength !== metadata.size)
      throw new Error("Attachment extraction source size mismatch");
    if (this.closed) throw new Error("Attachment extractor is closed");
    const revision = attachmentTextRevision(bytes);
    const data = new Uint8Array(bytes);
    const worker = new Worker(this.workerPath, {
      workerData: { metadata, bytes: data },
      transferList: [data.buffer],
      execArgv: [],
      env: {},
    });
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error, result?: AttachmentExtraction) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        this.active.delete(worker);
        const ending = worker.terminate();
        this.ending.add(ending);
        void ending.finally(() => this.ending.delete(ending)).catch(() => {});
        if (error) reject(error);
        else resolve(result!);
      };
      const abort = () =>
        finish(
          new DOMException("Attachment extraction cancelled", "AbortError"),
        );
      const timer =
        this.timeoutMs === undefined
          ? undefined
          : setTimeout(
              () => finish(new Error("Attachment extraction timed out")),
              this.timeoutMs,
            );
      this.active.set(worker, (error) => finish(error));
      signal?.addEventListener("abort", abort, { once: true });
      worker.once("error", (error) => finish(error));
      worker.once("exit", (code) => {
        if (!settled)
          finish(
            new Error(`Attachment extractor exited without a result (${code})`),
          );
      });
      worker.once("message", (input) => {
        try {
          const reply = replySchema.parse(input);
          if (!reply.ok) {
            finish(new Error(reply.error));
            return;
          }
          if (
            reply.result.revision !== revision ||
            reply.result.attachment.id !== metadata.id ||
            reply.result.attachment.name !== metadata.name ||
            reply.result.attachment.mimeType !== metadata.mimeType ||
            reply.result.attachment.size !== metadata.size
          )
            throw new Error("Attachment extraction source mismatch");
          const { pages, ...result } = reply.result;
          const { previewText, browserAnnotation, codeReviewAnnotation, ...attachment } =
            result.attachment;
          finish(undefined, {
            ...result,
            attachment: {
              ...attachment,
              ...(previewText !== undefined ? { previewText } : {}),
              ...(browserAnnotation !== undefined
                ? {
                    browserAnnotation:
                      browserAnnotation as import("@yomni/contracts").BrowserAnnotationMetadata,
                  }
                : {}),
              ...(codeReviewAnnotation ? { codeReviewAnnotation } : {}),
            },
            ...(pages !== undefined ? { pages } : {}),
          });
        } catch (error) {
          finish(
            error instanceof Error
              ? error
              : new Error("Invalid attachment extraction reply"),
          );
        }
      });
      if (signal?.aborted) abort();
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const stop of [...this.active.values()])
      stop(new Error("Attachment extractor is closed"));
    await Promise.allSettled([...this.ending]);
  }
}
