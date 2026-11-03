import type { MarkdownRequest, MarkdownResponse } from "./markdown-parse";
import MarkdownWorker from "./markdown.worker?worker&inline";

type Job = {
  request: MarkdownRequest;
  receive: (response: MarkdownResponse) => void;
};
let worker: Worker | undefined;
let retryAt = 0;
let sequence = 0;
let inFlight: { owner: object; job: Job } | undefined;
const pending = new Map<object, Job>();

function dispatch() {
  if (inFlight || !pending.size) return;
  const [owner, job] = pending.entries().next().value!;
  pending.delete(owner);
  if (Date.now() < retryAt) {
    job.receive({ id: job.request.id, error: "Markdown worker unavailable" });
    dispatch();
    return;
  }
  inFlight = { owner, job };
  try {
    if (!worker) {
      worker = new MarkdownWorker();
      const currentWorker = worker;
      worker.onmessage = ({ data }: MessageEvent<MarkdownResponse>) => {
        const current = inFlight;
        if (!current || data.id !== current.job.request.id) return;
        inFlight = undefined;
        current.job.receive(data);
        dispatch();
      };
      worker.onerror = (event) => {
        if (worker !== currentWorker) return;
        event.preventDefault?.();
        retryAt = Date.now() + 2000;
        worker?.terminate();
        worker = undefined;
        const current = inFlight;
        inFlight = undefined;
        current?.job.receive({
          id: current.job.request.id,
          error: event.message || "Markdown worker unavailable",
        });
        dispatch();
      };
    }
    worker.postMessage(job.request);
  } catch (error) {
    retryAt = Date.now() + 2000;
    worker?.terminate();
    worker = undefined;
    inFlight = undefined;
    job.receive({ id: job.request.id, error: String(error) });
    dispatch();
  }
}

/** One worker, one in-flight document, at most one latest update per viewer.
 * A fast token stream cannot build an ever-growing parse queue. */
export function requestMarkdown(
  owner: object,
  content: string,
  knownKeys: readonly string[],
  receive: Job["receive"],
) {
  pending.set(owner, {
    request: { id: ++sequence, content, knownKeys },
    receive,
  });
  dispatch();
}
export function cancelMarkdown(owner: object) {
  pending.delete(owner);
  if (inFlight?.owner === owner) {
    if (pending.size) inFlight.job.receive = () => {};
    else inFlight = undefined;
  }
  if (!pending.size && !inFlight) {
    worker?.terminate();
    worker = undefined;
  }
}
