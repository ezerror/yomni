/** Bounded, cancellable handoff from process callbacks to an async generator. */
export class EventQueue<T> {
  private values: T[] = [];
  private wake: (() => void) | undefined;
  private error: Error | undefined;
  push(value: T) {
    if (this.error) return;
    if (this.values.length >= 4096)
      return this.fail(new Error("CLI event backlog exceeds limit"));
    this.values.push(value);
    this.wake?.();
  }
  fail(error: Error) {
    this.error = error;
    this.wake?.();
  }
  async take(signal: AbortSignal): Promise<T> {
    const abort = () => this.wake?.();
    signal.addEventListener("abort", abort, { once: true });
    try {
      while (!this.values.length) {
        signal.throwIfAborted();
        if (this.error) throw this.error;
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
      signal.throwIfAborted();
      return this.values.shift()!;
    } finally {
      this.wake = undefined;
      signal.removeEventListener("abort", abort);
    }
  }
}
