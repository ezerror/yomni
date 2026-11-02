import { scheduleDeadline } from "./deadline";
/** Wait for lifecycle work; a deadline applies only when explicitly requested. */
export async function lifecycle<T>(
  operation: Promise<T>,
  timeoutMs?: number,
): Promise<T> {
  if (!timeoutMs) return operation;
  let cancelDeadline: (() => void) | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        cancelDeadline = scheduleDeadline(timeoutMs, () =>
          reject(new Error("Plugin lifecycle timeout")),
        );
      }),
    ]);
  } finally {
    cancelDeadline?.();
  }
}
export async function cancellable<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  let abort: () => void = () => {};
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
