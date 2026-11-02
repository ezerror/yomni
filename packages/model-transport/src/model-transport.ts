import { setTimeout as delay } from "node:timers/promises";
import type { RetryGate } from "./retry-gate";
type RecoveryBudgetPort = Pick<RetryGate, "request">;

/** Retry only before a response stream is handed to the adapter. Never replay tools. */
export async function fetchModel(
  url: string,
  init: RequestInit,
  retries = 2,
  recovery?: RecoveryBudgetPort,
): Promise<Response> {
  const signal = init.signal ?? undefined;
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    let response: Response;
    const headersController = new AbortController();
    const headersTimer = setTimeout(
      () => headersController.abort(new Error("MODEL_HEADERS_TIMEOUT")),
      60_000,
    );
    try {
      response = await fetch(url, {
        ...init,
        signal: AbortSignal.any([
          ...(signal ? [signal] : []),
          headersController.signal,
        ]),
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (
        attempt >= retries ||
        (recovery && !(await recovery.request("transport")))
      )
        throw error;
      await delay(500 * 2 ** attempt, undefined, { signal });
      continue;
    } finally {
      clearTimeout(headersTimer);
    }
    if (
      ![408, 429, 500, 502, 503, 504].includes(response.status) ||
      attempt >= retries ||
      (recovery && !(await recovery.request("http-status")))
    )
      return response;
    const retryAfter = response.headers.get("retry-after");
    const seconds = retryAfter === null ? NaN : Number(retryAfter);
    const requested = Number.isFinite(seconds)
      ? seconds * 1000
      : retryAfter
        ? Date.parse(retryAfter) - Date.now()
        : 0;
    await response.body?.cancel();
    await delay(
      Math.min(30_000, Math.max(500 * 2 ** attempt, requested || 0)),
      undefined,
      { signal },
    );
  }
}

export async function readModelChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
  idleMs = 60_000,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout>;
  let onAbort: () => void = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    const stop = (error: unknown) => {
      reject(error);
      void reader.cancel().catch(() => {});
    };
    onAbort = () => stop(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(
      () => stop(new Error("MODEL_STREAM_IDLE_TIMEOUT")),
      idleMs,
    );
  });
  try {
    return await Promise.race([reader.read(), interrupted]);
  } finally {
    clearTimeout(timer!);
    signal.removeEventListener("abort", onAbort);
  }
}
