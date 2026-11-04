/** Cancellation survives IPC/bundle realms through these public error fields. */
export function isServiceCancellation(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    (("name" in error && error.name === "AbortError") ||
      ("code" in error && error.code === "CANCELLED"))
  );
}

/**
 * Races work against an AbortSignal.
 *
 * Kept apart from the browser driver so that modules needing only cancellation
 * do not pull `puppeteer-core` into their bundle.
 */
export function abortable<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("Cancelled"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
