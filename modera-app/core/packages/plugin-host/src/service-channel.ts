/** Runtime-independent lifecycle helpers; no Agent, Electron or filesystem imports. */
export class ServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

export function raceAbort<T>(
  work: () => T | PromiseLike<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () =>
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new ServiceError("CANCELLED", "Service call aborted"),
      );
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    try {
      Promise.resolve(work())
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", abort));
    } catch (error) {
      signal.removeEventListener("abort", abort);
      reject(error);
    }
  });
}

export interface ChannelLease {
  signal: AbortSignal;
  check(): void;
  close(): void;
}

/** One outstanding pull, no prefetch, cleanup even if the provider ignores abort. */
export function managedIterator(
  source: AsyncIterator<unknown>,
  lease: ChannelLease,
  copy: (value: unknown) => unknown,
): AsyncIterableIterator<unknown> {
  let closed = false;
  let pulling = false;
  let terminalError: unknown;
  const stop = () => {
    if (closed) return;
    if (lease.signal.aborted) terminalError = lease.signal.reason;
    closed = true;
    lease.signal.removeEventListener("abort", stop);
    // An uncooperative iterator cannot hold up host shutdown.
    try {
      void Promise.resolve(source.return?.()).catch(() => {});
    } catch {
      /* already cancelled */
    }
    lease.close();
  };
  lease.signal.addEventListener("abort", stop, { once: true });
  if (lease.signal.aborted) stop();
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      if (terminalError) throw terminalError;
      if (closed) return { done: true, value: undefined };
      lease.signal.throwIfAborted();
      if (pulling)
        throw new ServiceError(
          "CONCURRENT_PULL",
          "Only one service stream pull may be pending",
        );
      pulling = true;
      try {
        lease.check();
        const item = await raceAbort(() => source.next(), lease.signal);
        lease.check();
        if (item.done) {
          stop();
          return { done: true, value: undefined };
        }
        return { done: false, value: copy(item.value) };
      } catch (error) {
        stop();
        throw error;
      } finally {
        pulling = false;
      }
    },
    async return() {
      stop();
      return { done: true, value: undefined };
    },
    async throw(error) {
      stop();
      throw error;
    },
  };
}

/** Push event adapter; cancellation/overflow disposes the subscription once. */
export function eventIterator(
  subscribe: (emit: (value: unknown) => void) => () => void,
  signal: AbortSignal,
  copy: (value: unknown) => unknown,
  capacity = 64,
  onFailure: (error: unknown) => void = () => {},
): AsyncIterator<unknown> {
  const queue: unknown[] = [];
  let waiter: ((value: IteratorResult<unknown>) => void) | undefined;
  let failure: unknown;
  let rejectWaiter: ((error: unknown) => void) | undefined;
  let cleanup: (() => void) | undefined;
  let ended = false;
  const finish = (error?: unknown) => {
    if (ended) return;
    ended = true;
    failure = error;
    queue.length = 0;
    signal.removeEventListener("abort", abort);
    const dispose = cleanup;
    cleanup = undefined;
    try {
      dispose?.();
    } catch {
      /* revocation must finish */
    }
    if (error) rejectWaiter?.(error);
    else waiter?.({ done: true, value: undefined });
    waiter = undefined;
    rejectWaiter = undefined;
    if (error) onFailure(error);
  };
  const abort = () =>
    finish(
      signal.reason ??
        new ServiceError("CANCELLED", "Event subscription aborted"),
    );
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const dispose = subscribe((value) => {
      if (ended) return;
      try {
        const item = copy(value);
        if (waiter) {
          const deliver = waiter;
          waiter = undefined;
          rejectWaiter = undefined;
          deliver({ done: false, value: item });
        } else if (queue.length < capacity) queue.push(item);
        else
          finish(
            new ServiceError(
              "BUFFER_OVERFLOW",
              "Service event buffer exceeded 64 items",
            ),
          );
      } catch (error) {
        finish(error);
      }
    });
    if (typeof dispose !== "function")
      throw new ServiceError(
        "INVALID_EVENT",
        "Event subscription must return cleanup",
      );
    if (ended) dispose();
    else cleanup = dispose;
  } catch (error) {
    finish(error);
    throw error;
  }
  return {
    next() {
      if (failure) return Promise.reject(failure);
      if (ended) return Promise.resolve({ done: true, value: undefined });
      if (queue.length)
        return Promise.resolve({ done: false, value: queue.shift() });
      return new Promise((resolve, reject) => {
        waiter = resolve;
        rejectWaiter = reject;
      });
    },
    async return() {
      finish();
      return { done: true, value: undefined };
    },
  };
}
